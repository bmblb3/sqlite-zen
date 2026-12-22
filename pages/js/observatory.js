// Money observatory — everything is computed client-side from four small queries.
// Datasette caps SQL results (default 1000 rows), so transactions are read with keyset paging.

const API = "/data.json";
const DAY = 86400;
const SVGNS = "http://www.w3.org/2000/svg";

// ───────────────────────── tiny DOM helpers ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity))
    if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const k of kids.flat(Infinity))
    if (k != null && k !== false)
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
function put(el, ...kids) {
  el.replaceChildren(
    ...kids.flat(Infinity).filter((k) => k != null && k !== false),
  );
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + f(x), 0);
const median = (arr) => {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y),
    m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ───────────────────────── data access ─────────────────────────
async function q(sql, params = {}) {
  const res = await fetch(
    API + "?" + new URLSearchParams({ sql, _shape: "array", ...params }),
  );
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${res.status} ${res.statusText}`);
  }
  if (!res.ok || !Array.isArray(body))
    throw new Error(body?.error ?? body?.title ?? res.statusText);
  return body;
}
async function loadTxns(onPage) {
  const out = [];
  let last = "-9223372036854775808";
  for (;;) {
    const page = await q(
      `SELECT id, account_id AS a, at, utc_offset AS o, amount AS v, description AS d, category_id AS c
       FROM txn WHERE id > CAST(:last AS INTEGER) ORDER BY id LIMIT 10000`,
      { last },
    );
    if (!page.length) break;
    for (const r of page) out.push(r);
    last = String(page[page.length - 1].id);
    onPage?.(out.length);
  }
  return out;
}

// ───────────────────────── formatting ─────────────────────────
const fmtCache = new Map();
function money(
  minor,
  cur,
  { compact = false, sign = false, whole = false } = {},
) {
  const key = `${cur.code}|${compact}|${sign}|${whole}`;
  let f = fmtCache.get(key);
  if (!f) {
    const digits = whole ? 0 : cur.minor;
    f = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: cur.code,
      ...(compact
        ? { notation: "compact", maximumFractionDigits: 1 }
        : { minimumFractionDigits: digits, maximumFractionDigits: digits }),
      ...(sign ? { signDisplay: "exceptZero" } : {}),
    });
    fmtCache.set(key, f);
  }
  return f.format(minor / 10 ** cur.minor);
}
const pct = (x, digits = 0) =>
  new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: digits,
    signDisplay: "auto",
  }).format(x);
const spct = (x) =>
  new Intl.NumberFormat(undefined, {
    style: "percent",
    maximumFractionDigits: 0,
    signDisplay: "exceptZero",
  }).format(x);
const intf = new Intl.NumberFormat();
const dtf = (o) =>
  new Intl.DateTimeFormat(undefined, { timeZone: "UTC", ...o });
const F = {
  full: dtf({ day: "numeric", month: "short", year: "numeric" }),
  dm: dtf({ day: "numeric", month: "short" }),
  mon: dtf({ month: "short" }),
  monY: dtf({ month: "short", year: "numeric" }),
  long: dtf({
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }),
  wd: dtf({ weekday: "short" }),
};
const dayDate = (d) => new Date(d * DAY * 1000);
const fd = (d, f = F.full) => f.format(dayDate(d));
const ymd = (d) => {
  const x = dayDate(d);
  return [x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()];
};
const dayOf = (y, m, dd = 1) => Date.UTC(y, m, dd) / 864e5;
const tzLabel = (off) => {
  const sg = off < 0 ? "−" : "+",
    a = Math.abs(off),
    hh = Math.floor(a / 60),
    mm = a % 60;
  return `UTC${sg}${hh}${mm ? ":" + String(mm).padStart(2, "0") : ""}`;
};
const hhmm = (t) =>
  `${String(t.hour).padStart(2, "0")}:${String(t.min).padStart(2, "0")}`;
const WD = Array.from({ length: 7 }, (_, i) => F.wd.format(dayDate(4 + i))); // day 4 = Mon 5 Jan 1970

// ───────────────────────── tooltip ─────────────────────────
const tip = $("#tip");
function showTip(ev, title, rows = [], note) {
  put(
    tip,
    title ? h("div", { class: "tt" }, title) : null,
    rows.map((r) =>
      h(
        "div",
        { class: "tr" },
        h("span", {
          class: `key ${r.kind ?? "line"}`,
          style: {
            background: r.color ?? "transparent",
            ...(r.kind === "dash" ? { background: "none" } : {}),
          },
        }),
        h("b", {}, r.value),
        h("span", {}, r.label ?? ""),
      ),
    ),
    note ? h("div", { class: "note" }, note) : null,
  );
  tip.classList.add("on");
  const pt = ev.touches?.[0] ?? ev;
  let x = pt.clientX,
    y = pt.clientY;
  if (pt.clientX == null) {
    const b = ev.target.getBoundingClientRect();
    x = b.right;
    y = b.top;
  }
  const w = tip.offsetWidth,
    hh = tip.offsetHeight;
  let left = x + 16,
    top = y - hh - 12;
  if (left + w > innerWidth - 8) left = x - w - 16;
  if (top < 8) top = y + 18;
  tip.style.left = clamp(left, 8, innerWidth - w - 8) + "px";
  tip.style.top = clamp(top, 8, innerHeight - hh - 8) + "px";
}
const hideTip = () => tip.classList.remove("on");
addEventListener("scroll", hideTip, { passive: true });

// ───────────────────────── chart helpers ─────────────────────────
function niceTicks(lo, hi, n = 4) {
  if (!(hi > lo)) {
    hi = lo + 1;
  }
  const raw = (hi - lo) / n,
    mag = 10 ** Math.floor(Math.log10(raw)),
    e = raw / mag;
  const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * mag;
  const out = [];
  for (
    let v = Math.floor(lo / step) * step;
    v <= Math.ceil(hi / step) * step + step / 2;
    v += step
  )
    out.push(+v.toPrecision(12));
  return out;
}
const lin = (d0, d1, r0, r1) => (v) =>
  d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
function barPath(x, y0, y1, w, r = 4) {
  const hgt = Math.abs(y1 - y0);
  if (hgt < 0.5) return "";
  r = Math.min(r, hgt, w / 2);
  const d = y1 < y0 ? 1 : -1; // up = round top
  return `M${x},${y0}V${y1 + d * r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + d * r}V${y0}Z`;
}
function timeTicks(d0, d1, width) {
  const span = d1 - d0,
    out = [];
  if (span <= 75) {
    const step = span <= 21 ? 1 : 7;
    for (
      let d = d0 + ((7 - ((d0 + 3) % 7)) % 7) * (step === 7);
      d <= d1;
      d += step
    )
      out.push({ d, label: fd(d, F.dm) });
  } else {
    let [y, m] = ymd(d0);
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
    for (
      let d = dayOf(y, m);
      d <= d1;
      m++, d = dayOf(y + Math.floor(m / 12), m % 12)
    ) {
      const mm = ((m % 12) + 12) % 12;
      out.push({
        d,
        label: mm === 0 ? String(y + Math.floor(m / 12)) : fd(d, F.mon),
        year: mm === 0,
      });
    }
  }
  const maxN = Math.max(2, Math.floor(width / 64));
  if (out.length <= maxN) return out;
  const k = Math.ceil(out.length / maxN);
  const yrs = out.filter((t) => t.year);
  if (yrs.length >= 2 && span > 600)
    return yrs.length <= maxN
      ? yrs
      : yrs.filter((_, i) => i % Math.ceil(yrs.length / maxN) === 0);
  return out.filter((_, i) => i % k === 0);
}
function crosshair(svg, { m, W, H, n, xAt, onMove }) {
  const line = s("line", {
    y1: m.t,
    y2: H - m.b,
    stroke: "var(--base)",
    "stroke-width": 1,
    opacity: 0,
  });
  const hit = s("rect", {
    x: m.l,
    y: 0,
    width: Math.max(0, W - m.l - m.r),
    height: H,
    fill: "transparent",
    style: "cursor:crosshair",
  });
  const move = (ev) => {
    const b = svg.getBoundingClientRect(),
      pt = ev.touches?.[0] ?? ev;
    let best = 0,
      bd = Infinity;
    const px = pt.clientX - b.left;
    for (let i = 0; i < n; i++) {
      const dd = Math.abs(xAt(i) - px);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    }
    line.setAttribute("x1", xAt(best));
    line.setAttribute("x2", xAt(best));
    line.setAttribute("opacity", 1);
    onMove(ev, best, true);
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerdown", move);
  hit.addEventListener("pointerleave", () => {
    line.setAttribute("opacity", 0);
    hideTip();
    onMove(null, -1, false);
  });
  svg.append(line, hit);
  return line;
}
function yAxis(g, ticksV, y, m, W, fmt) {
  for (const v of ticksV) {
    g.append(
      s("line", {
        x1: m.l,
        x2: W - m.r,
        y1: y(v),
        y2: y(v),
        stroke: v === 0 ? "var(--base)" : "var(--grid)",
        "stroke-width": 1,
      }),
    );
    g.append(
      s(
        "text",
        { x: m.l - 8, y: y(v) + 3.5, "text-anchor": "end", class: "tick" },
        fmt(v),
      ),
    );
  }
}

// ───────────────────────── model ─────────────────────────
const XFER_CAT = /transfer/i;
const XFER_DESC = /^(opening|initial|starting) balance$/i;
// Investment returns: real changes in net worth, but neither earning nor spending, so they are kept
// out of every income/spending analysis and shown on their own instead.
const RETURNS_CAT = /^returns$/i;
const todayDay = () =>
  Math.floor((Date.now() / 1000 - new Date().getTimezoneOffset() * 60) / DAY);

function buildModel(curs, accts, cats, raw) {
  const CUR = new Map(
    curs.map((c) => [c.id, { id: c.id, code: c.code, minor: c.minor_units }]),
  );
  const ACCT = new Map(
    accts.map((a) => [
      a.id,
      { id: a.id, name: a.name, cur: CUR.get(a.currency_id) },
    ]),
  );
  const CAT = new Map(cats.map((c) => [c.id, c.name]));
  const T = raw
    .map((r) => {
      const local = r.at + r.o * 60,
        day = Math.floor(local / DAY),
        sec = local - day * DAY;
      return {
        id: r.id,
        acct: ACCT.get(r.a),
        at: r.at,
        off: r.o,
        v: r.v,
        desc: r.d,
        cat: r.c,
        catName: r.c == null ? null : (CAT.get(r.c) ?? `#${r.c}`),
        day,
        hour: Math.floor(sec / 3600),
        min: Math.floor((sec % 3600) / 60),
        dow: (((day + 3) % 7) + 7) % 7,
        transfer: false,
        returns: r.c != null && RETURNS_CAT.test(CAT.get(r.c) ?? ""),
        pair: null,
        away: false,
      };
    })
    .filter((t) => t.acct);
  T.sort((a, b) => a.at - b.at || a.id - b.id);

  // transfers: by category / description, then by matching opposite amounts across accounts within 4 days
  for (const t of T)
    if (
      !t.returns &&
      ((t.catName && XFER_CAT.test(t.catName)) ||
        (t.desc && XFER_DESC.test(t.desc)))
    )
      t.transfer = true;
  const pos = new Map();
  for (const t of T)
    if (t.v > 0 && !t.returns) {
      const k = t.acct.cur.id + "|" + t.v;
      (pos.get(k) ?? pos.set(k, []).get(k)).push(t);
    }
  for (const t of T) {
    if (t.v >= 0 || t.pair || t.returns) continue;
    const list = pos.get(t.acct.cur.id + "|" + -t.v);
    const p = list?.find(
      (p) => !p.pair && p.acct !== t.acct && Math.abs(p.at - t.at) <= 4 * DAY,
    );
    if (p) {
      p.pair = t;
      t.pair = p;
      p.transfer = t.transfer = true;
    }
  }

  // time zones: "home" = most common offset (+ its DST sibling). Accounts stamped by a fixed clock
  // (one offset, used in most months) are ignored, so a broker in New York doesn't look like a trip.
  const fixedClock = new Set();
  for (const a of ACCT.values()) {
    const ts = T.filter((t) => t.acct === a);
    if (ts.length < 12) continue;
    const c = new Map();
    for (const t of ts) c.set(t.off, (c.get(t.off) ?? 0) + 1);
    const top = [...c.values()].sort((x, y) => y - x)[0];
    const months = new Set(ts.map((t) => Math.floor(t.day / 30.44)));
    const spanM = (ts.at(-1).day - ts[0].day) / 30.44 + 1;
    if (top / ts.length >= 0.95 && spanM >= 6 && months.size / spanM >= 0.5)
      fixedClock.add(a);
  }
  const offCount = new Map();
  for (const t of T)
    if (!fixedClock.has(t.acct))
      offCount.set(t.off, (offCount.get(t.off) ?? 0) + 1);
  const ranked = [...offCount].sort((a, b) => b[1] - a[1]);
  const HOME = new Set();
  if (ranked.length) {
    const [top, n] = ranked[0];
    for (const [o, c] of ranked)
      if (Math.abs(o - top) <= 60 && c >= 0.15 * n) HOME.add(o);
  }
  const trips = [];
  let cur = null;
  for (const t of T) {
    if (fixedClock.has(t.acct) || HOME.has(t.off)) continue;
    if (cur && t.day - cur.end <= 4) {
      cur.end = Math.max(cur.end, t.day);
      cur.offs.set(t.off, (cur.offs.get(t.off) ?? 0) + 1);
      cur.n++;
    } else {
      cur = { start: t.day, end: t.day, offs: new Map([[t.off, 1]]), n: 1 };
      trips.push(cur);
    }
  }
  const realTrips = trips
    .filter((tr) => tr.n >= 2)
    .map((tr) => ({
      ...tr,
      off: [...tr.offs].sort((a, b) => b[1] - a[1])[0][0],
      legs: [...tr.offs.keys()],
    }));
  const awayDays = new Set();
  for (const tr of realTrips)
    for (let d = tr.start; d <= tr.end; d++) awayDays.add(d);
  for (const t of T) t.away = !fixedClock.has(t.acct) && !HOME.has(t.off);

  const firstDay = T.length ? T[0].day : todayDay();
  const lastDay = Math.max(todayDay(), T.length ? T.at(-1).day : 0);
  return {
    CUR,
    ACCT,
    CAT,
    T,
    HOME,
    trips: realTrips,
    awayDays,
    firstDay,
    lastDay,
  };
}

// ───────────────────────── state ─────────────────────────
const RANGES = [
  ["1M", 30],
  ["3M", 91],
  ["6M", 182],
  ["YTD", "ytd"],
  ["1Y", 365],
  ["2Y", 730],
  ["All", "all"],
];
const saved = JSON.parse(localStorage.getItem("observatory") ?? "{}");
const state = {
  cur: saved.cur ?? null,
  range: saved.range ?? "1Y",
  hideXfer: saved.hideXfer ?? true,
  ignoreRet: saved.ignoreRet ?? false,
  off: new Set(saved.off ?? []),
  theme: saved.theme ?? null,
  cat: null,
  day: null,
  bar: null, // a selected cash-flow bar: { a, b, side: "in" | "out" | null, label }
  search: "",
  flowSide: "out",
  limit: 150,
};
const persist = () =>
  localStorage.setItem(
    "observatory",
    JSON.stringify({
      cur: state.cur,
      range: state.range,
      hideXfer: state.hideXfer,
      ignoreRet: state.ignoreRet,
      off: [...state.off],
      theme: state.theme,
    }),
  );
if (state.theme) document.documentElement.dataset.theme = state.theme;

let M; // model
let lastHero = null;

function context() {
  const cur = M.CUR.get(state.cur);
  const accts = [...M.ACCT.values()].filter((a) => a.cur === cur);
  const on = new Set(accts.filter((a) => !state.off.has(a.id)));
  const r1 = M.lastDay;
  const spec = RANGES.find((r) => r[0] === state.range)?.[1] ?? 365;
  let r0 =
    spec === "all"
      ? M.firstDay
      : spec === "ytd"
        ? dayOf(ymd(r1)[0], 0)
        : r1 - spec + 1;
  r0 = Math.min(r1, Math.max(r0, M.firstDay));
  const len = r1 - r0 + 1,
    p1 = r0 - 1,
    p0 = r0 - len;
  const mine = M.T.filter((t) => on.has(t.acct) && !(state.ignoreRet && t.returns));
  const visible = mine.filter((t) => !(state.hideXfer && t.transfer));
  const flows = visible.filter((t) => !t.returns); // earning & spending only
  const returns = mine.filter((t) => t.returns);
  return {
    cur,
    accts,
    on,
    r0,
    r1,
    len,
    p0,
    p1,
    prevValid: p0 >= M.firstDay,
    mine,
    flows,
    inRange: flows.filter((t) => t.day >= r0 && t.day <= r1),
    prev: flows.filter((t) => t.day >= p0 && t.day <= p1),
    ledger: visible.filter((t) => t.day >= r0 && t.day <= r1), // the ledger shows returns too
    retNow: sum(returns, (t) => (t.day >= r0 && t.day <= r1 ? t.v : 0)),
    retPrev: sum(returns, (t) => (t.day >= p0 && t.day <= p1 ? t.v : 0)),
    hasReturns: returns.length > 0,
  };
}

// ───────────────────────── top bar ─────────────────────────
function seg(options, value, onPick, label) {
  return h(
    "div",
    { class: "seg", role: "group", "aria-label": label },
    options.map(([v, text]) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(v === value),
          onclick: () => onPick(v),
        },
        text,
      ),
    ),
  );
}
function renderBar() {
  const usedCurs = [...new Set(M.T.map((t) => t.acct.cur))].sort((a, b) =>
    a.code.localeCompare(b.code),
  );
  const mark = s(
    "svg",
    { width: 26, height: 26, viewBox: "0 0 26 26", "aria-hidden": "true" },
    s("circle", {
      cx: 13,
      cy: 13,
      r: 12,
      fill: "none",
      stroke: "var(--ink)",
      "stroke-width": 1.5,
    }),
    s("path", {
      d: "M5 17 L10 11 L14 14 L21 7",
      fill: "none",
      stroke: "var(--s1)",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
    s("circle", { cx: 21, cy: 7, r: 2.2, fill: "var(--s1)" }),
  );
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  put(
    $("#bar"),
    h(
      "div",
      { class: "brand" },
      mark,
      h(
        "div",
        {},
        "Money observatory",
        h("br"),
        h(
          "small",
          {},
          `${intf.format(M.T.length)} transactions · since ${fd(M.firstDay, F.monY)}`,
        ),
      ),
    ),
    usedCurs.length > 1
      ? seg(
          usedCurs.map((c) => [c.id, c.code]),
          state.cur,
          (v) => {
            state.cur = v;
            state.cat = state.day = state.bar = null;
            update();
          },
          "Currency",
        )
      : null,
    seg(
      RANGES.map(([k]) => [k, k]),
      state.range,
      (v) => {
        state.range = v;
        state.day = state.bar = null;
        update();
      },
      "Date range",
    ),
    h(
      "label",
      {
        class: "switch",
        title:
          "Moves between your own accounts (matched pairs, or a category named like “Transfer”)",
      },
      h("input", {
        type: "checkbox",
        checked: state.hideXfer,
        onchange: (e) => {
          state.hideXfer = e.target.checked;
          update();
        },
      }),
      "Hide transfers",
    ),
    M.T.some((t) => t.returns)
      ? h(
          "label",
          {
            class: "switch",
            title:
              "Leave investment returns (category “Returns”) out everywhere, net worth and balances included",
          },
          h("input", {
            type: "checkbox",
            checked: state.ignoreRet,
            onchange: (e) => {
              state.ignoreRet = e.target.checked;
              update();
            },
          }),
          "Ignore returns",
        )
      : null,
    h(
      "button",
      {
        class: "icon-btn",
        type: "button",
        title: "Toggle theme",
        "aria-label": "Toggle theme",
        onclick: () => {
          state.theme = dark ? "light" : "dark";
          document.documentElement.dataset.theme = state.theme;
          persist();
          renderBar();
        },
      },
      dark ? "☀" : "☾",
    ),
  );
}

// ───────────────────────── cards ─────────────────────────
const C = {}; // section containers
function card(id, span, title, extra) {
  const body = h("div", { class: "body" });
  const sub = h("div", { class: "sub" });
  const actions = h("div", {
    class: "actions",
    style: { display: "flex", gap: "8px", alignItems: "center" },
  });
  const el = h(
    "section",
    { class: `card ${span} reveal`, id, "data-view": "chart" },
    title
      ? h(
          "div",
          { class: "head" },
          h("div", {}, h("h2", {}, title), sub),
          actions,
        )
      : null,
    body,
  );
  C[id] = { el, body, sub, actions, ...extra };
  return el;
}
function tableToggle(c) {
  const b = h(
    "button",
    {
      class: "ghost",
      type: "button",
      onclick: () => {
        c.el.dataset.view = c.el.dataset.view === "chart" ? "table" : "chart";
        b.textContent = c.el.dataset.view === "chart" ? "Table" : "Chart";
      },
    },
    c.el.dataset.view === "chart" ? "Table" : "Chart",
  );
  return b;
}
function tableView(headers, rows) {
  return h(
    "div",
    { class: "tview" },
    h(
      "table",
      {},
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          headers.map(([t, r]) => h("th", { class: r ? "r" : null }, t)),
        ),
      ),
      h(
        "tbody",
        {},
        rows.map((row) =>
          h(
            "tr",
            {},
            row.map((v, i) =>
              h("td", { class: headers[i][1] ? "r" : null }, v),
            ),
          ),
        ),
      ),
    ),
  );
}
function deltaEl(
  now,
  before,
  {
    upIsGood = true,
    money: cur = null,
    pp = false,
    abs = false, // money difference only, no percentage (for values that swing or flip sign)
    valid = true,
    vs = "vs previous period",
  } = {},
) {
  if (!valid || before == null || now == null || (!pp && !abs && before === 0))
    return h(
      "div",
      { class: "delta flat" },
      h("span", { class: "vs" }, "no comparison"),
    );
  const diff = pp || abs ? now - before : (now - before) / Math.abs(before);
  const flat = abs ? diff === 0 : Math.abs(diff) < 0.005;
  const up = diff > 0;
  const cls = flat ? "flat" : up === upIsGood ? "good" : "bad";
  const text = pp
    ? `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${Math.abs(diff * 100).toFixed(1)} pts`
    : spct(diff);
  return h(
    "div",
    { class: `delta ${cls}` },
    h("span", { "aria-hidden": "true" }, flat ? "→" : up ? "▲" : "▼"),
    abs
      ? money(now - before, cur, { sign: true, whole: true })
      : cur
        ? `${money(now - before, cur, { sign: true, whole: true })} (${text})`
        : text,
    h("span", { class: "vs" }, vs),
  );
}

// balances: daily running totals per account
function dailyBalances(ctx) {
  const n = M.lastDay - M.firstDay + 1;
  const per = new Map([...ctx.on].map((a) => [a, new Float64Array(n)]));
  for (const t of ctx.mine) {
    const arr = per.get(t.acct);
    arr[clamp(t.day - M.firstDay, 0, n - 1)] += t.v;
  }
  for (const arr of per.values())
    for (let i = 1; i < n; i++) arr[i] += arr[i - 1];
  const total = new Float64Array(n);
  for (const arr of per.values())
    for (let i = 0; i < n; i++) total[i] += arr[i];
  const at = (arr, d) =>
    d < M.firstDay ? 0 : arr[Math.min(d, M.lastDay) - M.firstDay];
  return { per, total, at };
}

// ── hero: net worth ──
function renderHero(ctx) {
  const c = C.hero,
    { cur } = ctx;
  const B = dailyBalances(ctx);
  const now = B.at(B.total, ctx.r1),
    then = B.at(B.total, ctx.r0 - 1);
  const valueEl = h("div", { class: "hero-value" });
  const paint = (v) => {
    const parts = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: cur.code,
      minimumFractionDigits: cur.minor,
      maximumFractionDigits: cur.minor,
    }).formatToParts(v / 10 ** cur.minor);
    put(
      valueEl,
      ...parts.map((p) =>
        p.type === "fraction" || p.type === "decimal"
          ? h("span", { class: "frac" }, p.value)
          : p.value,
      ),
    );
  };
  const from = lastHero?.code === cur.code ? lastHero.v : now * 0.92;
  if (reduced || from === now) paint(now);
  else {
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 700),
        e = 1 - (1 - k) ** 3;
      paint(Math.round(from + (now - from) * e));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  lastHero = { code: cur.code, v: now };

  const accts = [...ctx.accts].sort(
    (a, b) =>
      Math.abs(B.at(B.per.get(b) ?? [], ctx.r1)) -
        Math.abs(B.at(B.per.get(a) ?? [], ctx.r1)) ||
      a.name.localeCompare(b.name),
  );
  const allPer = dailyBalances({
    ...ctx,
    on: new Set(ctx.accts),
    mine: M.T.filter((t) => t.acct.cur === cur && !(state.ignoreRet && t.returns)),
  });
  const grossPos = sum(ctx.accts, (a) =>
    Math.max(0, allPer.at(allPer.per.get(a), ctx.r1)),
  );
  const acctList = h(
    "div",
    { class: "accts" },
    h("h3", {}, "Accounts · click to include or exclude"),
    accts.map((a) => {
      const arr = allPer.per.get(a),
        bal = allPer.at(arr, ctx.r1);
      const n = Math.min(60, ctx.len),
        pts = Array.from({ length: n }, (_, i) =>
          allPer.at(
            arr,
            Math.round(ctx.r0 + (i * (ctx.len - 1)) / Math.max(1, n - 1)),
          ),
        );
      const lo = Math.min(...pts),
        hi = Math.max(...pts);
      const x = lin(0, n - 1, 1, 63),
        y = lin(lo, hi === lo ? lo + 1 : hi, 21, 3);
      const spark = s(
        "svg",
        { width: 64, height: 24, "aria-hidden": "true" },
        s("path", {
          d: pts
            .map(
              (v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`,
            )
            .join(""),
          fill: "none",
          stroke: "var(--ink-3)",
          "stroke-width": 1.5,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }),
      );
      return h(
        "button",
        {
          class: "acct",
          type: "button",
          "aria-pressed": String(!state.off.has(a.id)),
          onclick: () => {
            state.off.has(a.id) ? state.off.delete(a.id) : state.off.add(a.id);
            update();
          },
        },
        h(
          "div",
          {},
          h("div", { class: "nm" }, a.name),
          h(
            "div",
            { class: "sh" },
            bal > 0 && grossPos
              ? `${pct(bal / grossPos)} of assets`
              : bal < 0
                ? "owed"
                : "—",
          ),
        ),
        spark,
        h("div", { class: "bal" }, money(bal, cur)),
      );
    }),
  );

  const chart = h("div", { class: "chart" });
  const label = h(
    "div",
    { class: "hero-label" },
    `Net worth · ${cur.code}`,
    ctx.on.size < ctx.accts.length
      ? h(
          "span",
          { class: "pill" },
          `${ctx.on.size} of ${ctx.accts.length} accounts`,
        )
      : null,
    state.ignoreRet && M.T.some((t) => t.returns && t.acct.cur === cur)
      ? h("span", { class: "pill" }, "excl. returns")
      : null,
    h("span", { style: { marginLeft: "auto" } }),
    tableToggle(c),
  );
  put(
    c.body,
    h(
      "div",
      { class: "hero" },
      h(
        "div",
        {},
        label,
        valueEl,
        deltaEl(now, then, {
          money: cur,
          valid: ctx.r0 - 1 >= M.firstDay,
          vs: `since ${fd(ctx.r0 - 1)}`,
        }),
        ctx.retNow
          ? h(
              "div",
              { class: "muted", style: { fontSize: "12.5px", marginTop: "2px" } },
              `of which ${money(ctx.retNow, cur, { whole: true, sign: true })} investment returns`,
            )
          : null,
        chart,
        h("div", { class: "tview-wrap" }),
      ),
      acctList,
    ),
  );
  c.draw = () => drawBalance(chart, ctx, B);
  c.draw();
}
function drawBalance(el, ctx, B) {
  const W = el.clientWidth || 600,
    H = 230,
    m = { t: 22, r: 12, b: 24, l: 56 };
  const n = ctx.len,
    step = Math.max(1, Math.floor(n / 900));
  const idx = [];
  for (let d = ctx.r0; d <= ctx.r1; d += step) idx.push(d);
  if (idx.at(-1) !== ctx.r1) idx.push(ctx.r1);
  const vals = idx.map((d) => B.at(B.total, d));
  let lo = Math.min(...vals),
    hi = Math.max(...vals);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 100;
  const tk = niceTicks(lo - pad, hi + pad, 4);
  const x = lin(ctx.r0, Math.max(ctx.r1, ctx.r0 + 1), m.l, W - m.r),
    y = lin(tk[0], tk.at(-1), H - m.b, m.t);
  const svg = s("svg", {
    width: W,
    height: H,
    role: "img",
    "aria-label": `Net worth from ${fd(ctx.r0)} to ${fd(ctx.r1)}`,
  });
  const gid = "g" + Math.random().toString(36).slice(2);
  svg.append(
    s(
      "defs",
      {},
      s(
        "linearGradient",
        { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 },
        s("stop", {
          offset: "0%",
          "stop-color": "var(--s1)",
          "stop-opacity": 0.18,
        }),
        s("stop", {
          offset: "100%",
          "stop-color": "var(--s1)",
          "stop-opacity": 0,
        }),
      ),
    ),
  );
  const g = s("g");
  svg.append(g);
  yAxis(g, tk, y, m, W, (v) => money(v, ctx.cur, { compact: true }));
  for (const t of timeTicks(ctx.r0, ctx.r1, W - m.l - m.r))
    g.append(
      s("text", { x: x(t.d), y: H - 6, "text-anchor": "middle" }, t.label),
    );
  // away-from-home bands
  for (const tr of M.trips) {
    if (tr.end < ctx.r0 || tr.start > ctx.r1) continue;
    const a = x(Math.max(tr.start, ctx.r0)),
      b = x(Math.min(tr.end + 1, ctx.r1));
    g.append(
      s("rect", {
        x: a,
        y: m.t,
        width: Math.max(2, b - a),
        height: H - m.t - m.b,
        fill: "var(--wash)",
      }),
    );
  }
  const line = idx
    .map(
      (d, i) => `${i ? "L" : "M"}${x(d).toFixed(1)},${y(vals[i]).toFixed(1)}`,
    )
    .join("");
  svg.append(
    s("path", {
      d: `${line}L${x(ctx.r1)},${H - m.b}L${x(ctx.r0)},${H - m.b}Z`,
      fill: `url(#${gid})`,
    }),
  );
  svg.append(
    s("path", {
      d: line,
      fill: "none",
      stroke: "var(--s1)",
      "stroke-width": 2,
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
    }),
  );
  // extremes
  const iMax = vals.indexOf(Math.max(...vals)),
    iMin = vals.indexOf(Math.min(...vals));
  for (const [i, lbl] of [
    [iMax, "high"],
    [iMin, "low"],
  ]) {
    if (i === vals.length - 1 || vals.length < 3) continue;
    const xx = x(idx[i]),
      yy = y(vals[i]);
    svg.append(
      s("circle", {
        cx: xx,
        cy: yy,
        r: 3,
        fill: "var(--surface)",
        stroke: "var(--ink-2)",
        "stroke-width": 1.5,
      }),
    );
    svg.append(
      s(
        "text",
        {
          x: clamp(xx, m.l + 30, W - m.r - 30),
          y: lbl === "high" ? yy - 9 : yy + 16,
          "text-anchor": "middle",
        },
        `${lbl} ${money(vals[i], ctx.cur, { compact: true })}`,
      ),
    );
  }
  svg.append(
    s("circle", {
      cx: x(ctx.r1),
      cy: y(vals.at(-1)),
      r: 4.5,
      fill: "var(--s1)",
      stroke: "var(--surface)",
      "stroke-width": 2,
    }),
  );
  const dot = s("circle", {
    r: 4.5,
    fill: "var(--s1)",
    stroke: "var(--surface)",
    "stroke-width": 2,
    opacity: 0,
  });
  const accts = [...ctx.on].sort((a, b) => a.name.localeCompare(b.name));
  crosshair(svg, {
    m,
    W,
    H,
    n: idx.length,
    xAt: (i) => x(idx[i]),
    onMove: (ev, i, on) => {
      dot.setAttribute("opacity", on ? 1 : 0);
      if (!on) return;
      const d = idx[i];
      dot.setAttribute("cx", x(d));
      dot.setAttribute("cy", y(vals[i]));
      const trip = M.trips.find((t) => d >= t.start && d <= t.end);
      showTip(
        ev,
        fd(d, F.long),
        [
          {
            color: "var(--s1)",
            value: money(vals[i], ctx.cur),
            label: "Net worth",
          },
          ...accts.map((a) => ({
            value: money(B.at(B.per.get(a), d), ctx.cur),
            label: a.name,
          })),
        ],
        trip ? `Away · ${tzLabel(trip.off)}` : null,
      );
    },
  });
  svg.append(dot);
  // table view (monthly closing balances)
  const rows = [];
  let [yy, mm] = ymd(ctx.r0);
  for (let d = dayOf(yy, mm + 1) - 1; ; ) {
    const dd = Math.min(d, ctx.r1);
    rows.push([fd(dd), money(B.at(B.total, dd), ctx.cur)]);
    if (d >= ctx.r1) break;
    mm++;
    d = dayOf(yy + Math.floor((mm + 1) / 12), (mm + 1) % 12) - 1;
  }
  const card = el.closest(".card");
  card
    .querySelector(".tview-wrap")
    .replaceChildren(
      tableView([["Date"], ["Net worth", true]], rows.reverse()),
    );
  put(el, svg);
}

// ── KPI strip ──
function renderKpis(ctx) {
  const agg = (arr) => {
    const inc = sum(arr, (t) => (t.v > 0 ? t.v : 0)),
      out = sum(arr, (t) => (t.v < 0 ? -t.v : 0));
    return {
      inc,
      out,
      net: inc - out,
      rate: inc > 0 ? (inc - out) / inc : null,
      perDay: out / ctx.len,
    };
  };
  const a = agg(ctx.inRange),
    b = ctx.prevValid ? agg(ctx.prev) : null;
  const { cur } = ctx;
  const vs = `vs prior ${ctx.len} days`;
  const tile = (label, value, d) =>
    h(
      "div",
      { class: "kpi" },
      h("div", { class: "lbl" }, label),
      h("div", { class: "val" }, value),
      d,
    );
  put(
    C.kpis.el,
    tile(
      "Money in",
      money(a.inc, cur, { whole: true }),
      deltaEl(a.inc, b?.inc, { valid: !!b, vs }),
    ),
    tile(
      "Money out",
      money(a.out, cur, { whole: true }),
      deltaEl(a.out, b?.out, { upIsGood: false, valid: !!b, vs }),
    ),
    tile(
      "Net saved",
      money(a.net, cur, { whole: true, sign: true }),
      deltaEl(a.net, b?.net, { valid: !!b && b.net !== 0, vs }),
    ),
    tile(
      "Savings rate",
      a.rate == null ? "—" : pct(a.rate),
      deltaEl(a.rate, b?.rate, {
        pp: true,
        valid: !!b && b.rate != null && a.rate != null,
        vs,
      }),
    ),
    tile(
      "Spent per day",
      money(a.perDay, cur, {
        whole: cur.minor === 0 || a.perDay >= 10000 * 10 ** cur.minor,
      }),
      deltaEl(a.perDay, b?.perDay, { upIsGood: false, valid: !!b, vs }),
    ),
    ctx.hasReturns
      ? tile(
          "Investment returns",
          money(ctx.retNow, cur, { whole: true, sign: true }),
          deltaEl(ctx.retNow, ctx.retPrev, {
            money: cur,
            abs: true,
            valid: ctx.prevValid,
            vs,
          }),
        )
      : null,
  );
  C.kpis.el.classList.toggle("six", ctx.hasReturns);
}

// ── cashflow ──
function buckets(ctx) {
  const weekly = ctx.len <= 120;
  const out = [];
  if (weekly) {
    for (let d = ctx.r0 - ((((ctx.r0 + 3) % 7) + 7) % 7); d <= ctx.r1; d += 7)
      out.push({
        a: d,
        b: d + 6,
        label: fd(d, F.dm),
        long: `Week of ${fd(d)}`,
      });
  } else {
    let [y, m] = ymd(ctx.r0);
    for (
      let d = dayOf(y, m);
      d <= ctx.r1;
      m++, d = dayOf(y + Math.floor(m / 12), m % 12)
    ) {
      const yy = y + Math.floor(m / 12),
        mm = m % 12;
      out.push({
        a: d,
        b: dayOf(yy, mm + 1) - 1,
        label:
          mm === 0 || !out.length
            ? `${fd(d, F.mon)} ’${String(yy).slice(2)}`
            : fd(d, F.mon),
        long: fd(d, F.monY),
      });
    }
  }
  const idx = (day) => {
    let lo = 0,
      hi = out.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      out[mid].a <= day ? (lo = mid) : (hi = mid - 1);
    }
    return lo;
  };
  for (const b of out) {
    b.inc = 0;
    b.out = 0;
  }
  for (const t of ctx.inRange) {
    const b = out[idx(t.day)];
    if (t.v > 0) b.inc += t.v;
    else b.out -= t.v;
  }
  return { list: out, weekly };
}
function renderCashflow(ctx) {
  const c = C.cash,
    { list, weekly } = buckets(ctx);
  c.sub.textContent = `${weekly ? "Weekly" : "Monthly"} money in and out · dot = net`;
  put(
    c.actions,
    h(
      "div",
      { class: "legend" },
      h(
        "span",
        {},
        h("i", { class: "key", style: { background: "var(--s1)" } }),
        "In",
      ),
      h(
        "span",
        {},
        h("i", { class: "key", style: { background: "var(--s2)" } }),
        "Out",
      ),
      h(
        "span",
        {},
        h("i", { class: "key dot", style: { background: "var(--ink)" } }),
        "Net",
      ),
    ),
    tableToggle(c),
  );
  const chart = h("div", { class: "chart" });
  put(
    c.body,
    chart,
    tableView(
      [[weekly ? "Week" : "Month"], ["In", true], ["Out", true], ["Net", true]],
      [...list]
        .reverse()
        .map((b) => [
          b.long,
          money(b.inc, ctx.cur),
          money(b.out, ctx.cur),
          money(b.inc - b.out, ctx.cur, { sign: true }),
        ]),
    ),
  );
  c.draw = () => {
    const W = chart.clientWidth || 600,
      H = 260,
      m = { t: 12, r: 8, b: 24, l: 56 };
    const hi = Math.max(1, ...list.map((b) => b.inc)),
      lo = -Math.max(1, ...list.map((b) => b.out));
    const tk = niceTicks(lo, hi, 5);
    const y = lin(tk[0], tk.at(-1), H - m.b, m.t),
      band = (W - m.l - m.r) / list.length;
    const bw = Math.min(24, Math.max(3, band * 0.5));
    const svg = s("svg", {
      width: W,
      height: H,
      role: "img",
      "aria-label": "Money in and out per period",
    });
    yAxis(svg, tk, y, m, W, (v) => money(v, ctx.cur, { compact: true }));
    const every = Math.ceil(
      list.length / Math.max(1, Math.floor((W - m.l) / 56)),
    );
    list.forEach((b, i) => {
      const cx = m.l + band * (i + 0.5);
      if (i % every === 0)
        svg.append(
          s("text", { x: cx, y: H - 6, "text-anchor": "middle" }, b.label),
        );
      const g = s("g", { class: "bk" });
      g._b = b;
      if (b.inc)
        g.append(
          s("path", {
            class: "in",
            d: barPath(cx - bw / 2, y(0) - 1, Math.min(y(b.inc), y(0) - 2), bw),
            fill: "var(--s1)",
          }),
        );
      if (b.out)
        g.append(
          s("path", {
            class: "out",
            d: barPath(
              cx - bw / 2,
              y(0) + 1,
              Math.max(y(-b.out), y(0) + 2),
              bw,
            ),
            fill: "var(--s2)",
          }),
        );
      if (b.inc || b.out)
        g.append(
          s("circle", {
            cx,
            cy: y(b.inc - b.out),
            r: 4,
            fill: "var(--ink)",
            stroke: "var(--surface)",
            "stroke-width": 2,
          }),
        );
      const hit = s("rect", {
        x: m.l + band * i,
        y: m.t,
        width: band,
        height: H - m.t - m.b,
        fill: "transparent",
        tabindex: 0,
        role: "button",
        "aria-label": `${b.long}: show transactions`,
        style: "cursor:pointer",
      });
      const on = (ev) => {
        g.setAttribute("opacity", 1);
        svg
          .querySelectorAll(".bk")
          .forEach((o) => o !== g && o.setAttribute("opacity", 0.45));
        showTip(ev, b.long, [
          {
            color: "var(--s1)",
            kind: "",
            value: money(b.inc, ctx.cur),
            label: "In",
          },
          {
            color: "var(--s2)",
            kind: "",
            value: money(b.out, ctx.cur),
            label: "Out",
          },
          {
            color: "var(--ink)",
            kind: "dot",
            value: money(b.inc - b.out, ctx.cur, { sign: true }),
            label: "Net",
          },
        ]);
      };
      const off = () => {
        paintSelection(svg);
        hideTip();
      };
      const pick = (side) => {
        const same = state.bar && state.bar.a === b.a && state.bar.side === side;
        state.bar = same ? null : { a: b.a, b: b.b, side, label: b.long };
        if (state.bar) state.day = null;
        C.cal.draw?.();
        paintSelection(svg);
        renderLedger(ctx, true);
      };
      hit.addEventListener("click", (ev) => {
        // above the zero line = the money-in bar, below = the money-out bar
        const side =
          ev.clientY - svg.getBoundingClientRect().top < y(0) ? "in" : "out";
        pick((side === "in" ? b.inc : b.out) ? side : null);
      });
      hit.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          pick(null);
        }
      });
      hit.addEventListener("pointermove", on);
      hit.addEventListener("focus", on);
      hit.addEventListener("pointerleave", off);
      hit.addEventListener("blur", off);
      svg.append(g, hit);
    });
    paintSelection(svg);
    put(chart, svg);
  };
  c.draw();
}
// dim everything except the selected cash-flow bar (or the whole period, if no side was picked)
function paintSelection(svg) {
  for (const g of svg.querySelectorAll(".bk")) {
    const sel = state.bar && g._b.a === state.bar.a;
    g.setAttribute("opacity", !state.bar || sel ? 1 : 0.3);
    for (const side of ["in", "out"])
      g.querySelector("." + side)?.setAttribute(
        "opacity",
        sel && state.bar.side && state.bar.side !== side ? 0.3 : 1,
      );
  }
}

// ── this month's pace ──
function renderPace(ctx) {
  const c = C.pace,
    today = M.lastDay,
    [y, mo, dom] = ymd(today);
  const dim = dayOf(y, mo + 1) - dayOf(y, mo);
  const outs = ctx.flows.filter((t) => t.v < 0);
  const cum = (yy, mm) => {
    const start = dayOf(yy, mm),
      n = dayOf(yy, mm + 1) - start,
      arr = new Float64Array(31);
    for (const t of outs)
      if (t.day >= start && t.day < start + n) arr[t.day - start] -= t.v;
    for (let i = 1; i < n; i++) arr[i] += arr[i - 1];
    for (let i = n; i < 31; i++) arr[i] = arr[n - 1];
    return arr;
  };
  // "typical" = the full months inside the selected range, before this one
  // (1M → last month, 3M → last 3, YTD → this year's, All → every month since the data starts;
  // a first month that the data only partly covers is skipped so it can't drag the average down)
  const hist = [];
  for (let k = 1; ; k++) {
    const mm = mo - k,
      yy = y + Math.floor(mm / 12),
      m12 = ((mm % 12) + 12) % 12;
    const start = dayOf(yy, m12),
      end = dayOf(yy, m12 + 1) - 1;
    if (end < ctx.r0 || start < M.firstDay) break;
    hist.push(cum(yy, m12));
  }
  const nowArr = cum(y, mo);
  const typ = new Float64Array(31);
  if (hist.length)
    for (let i = 0; i < 31; i++) typ[i] = sum(hist, (a) => a[i]) / hist.length;
  const spent = nowArr[dom - 1],
    typNow = typ[dom - 1],
    typEnd = typ[dim - 1];
  const proj =
    hist.length && typNow > 0 ? spent * (typEnd / typNow) : (spent / dom) * dim;
  c.sub.textContent = `${fd(dayOf(y, mo), F.monY)} · day ${dom} of ${dim}${
    hist.length ? "" : " · no full month in this range to compare with"
  }`;
  const ratio = typNow ? spent / typNow - 1 : null;
  put(
    c.actions,
    h(
      "div",
      { class: "legend" },
      h(
        "span",
        {},
        h("i", { class: "key line", style: { background: "var(--s1)" } }),
        "This month",
      ),
      hist.length
        ? h(
            "span",
            {},
            h("i", { class: "key dash" }),
            `Typical (${hist.length} mo)`,
          )
        : null,
    ),
  );
  const chart = h("div", { class: "chart" });
  put(
    c.body,
    h(
      "div",
      {
        style: {
          display: "flex",
          gap: "22px",
          flexWrap: "wrap",
          marginBottom: "8px",
        },
      },
      h(
        "div",
        {},
        h(
          "div",
          { class: "muted", style: { fontSize: "12.5px" } },
          "Spent so far",
        ),
        h(
          "div",
          {
            style: {
              fontSize: "24px",
              fontWeight: 640,
              letterSpacing: "-.02em",
            },
          },
          money(spent, ctx.cur, { whole: true }),
        ),
        ratio == null
          ? null
          : h(
              "div",
              {
                class: `delta ${Math.abs(ratio) < 0.03 ? "flat" : ratio > 0 ? "bad" : "good"}`,
              },
              ratio > 0 ? "▲" : "▼",
              `${spct(ratio)} vs typical by day ${dom}`,
            ),
      ),
      h(
        "div",
        {},
        h(
          "div",
          { class: "muted", style: { fontSize: "12.5px" } },
          "On pace for",
        ),
        h(
          "div",
          {
            style: {
              fontSize: "24px",
              fontWeight: 640,
              letterSpacing: "-.02em",
            },
          },
          money(proj, ctx.cur, { whole: true }),
        ),
        hist.length
          ? h(
              "div",
              { class: "muted", style: { fontSize: "12.5px" } },
              `typical month ${money(typEnd, ctx.cur, { whole: true })}`,
            )
          : null,
      ),
    ),
    chart,
  );
  c.draw = () => {
    const W = chart.clientWidth || 300,
      H = 168,
      m = { t: 10, r: 10, b: 22, l: 48 };
    const hi = Math.max(1, typEnd, spent);
    const tk = niceTicks(0, hi, 3);
    const x = lin(1, dim, m.l, W - m.r),
      yy = lin(0, tk.at(-1), H - m.b, m.t);
    const svg = s("svg", {
      width: W,
      height: H,
      role: "img",
      "aria-label": "Cumulative spending this month versus a typical month",
    });
    yAxis(svg, tk, yy, m, W, (v) => money(v, ctx.cur, { compact: true }));
    for (const d of [1, 8, 15, 22, dim])
      svg.append(s("text", { x: x(d), y: H - 6, "text-anchor": "middle" }, d));
    if (hist.length)
      svg.append(
        s("path", {
          d: Array.from(
            { length: dim },
            (_, i) => `${i ? "L" : "M"}${x(i + 1)},${yy(typ[i])}`,
          ).join(""),
          fill: "none",
          stroke: "var(--ink-2)",
          "stroke-width": 1.5,
          "stroke-dasharray": "6 4",
        }),
      );
    svg.append(
      s("path", {
        d: Array.from(
          { length: dom },
          (_, i) => `${i ? "L" : "M"}${x(i + 1)},${yy(nowArr[i])}`,
        ).join(""),
        fill: "none",
        stroke: "var(--s1)",
        "stroke-width": 2,
        "stroke-linejoin": "round",
      }),
    );
    svg.append(
      s("circle", {
        cx: x(dom),
        cy: yy(spent),
        r: 4.5,
        fill: "var(--s1)",
        stroke: "var(--surface)",
        "stroke-width": 2,
      }),
    );
    crosshair(svg, {
      m,
      W,
      H,
      n: dim,
      xAt: (i) => x(i + 1),
      onMove: (ev, i, on) => {
        if (!on) return;
        showTip(
          ev,
          `${fd(dayOf(y, mo, i + 1), F.dm)}`,
          [
            i < dom
              ? {
                  color: "var(--s1)",
                  value: money(nowArr[i], ctx.cur),
                  label: "This month",
                }
              : null,
            hist.length
              ? {
                  kind: "dash",
                  value: money(typ[i], ctx.cur),
                  label: "Typical",
                }
              : null,
          ].filter(Boolean),
        );
      },
    });
    put(chart, svg);
  };
  c.draw();
}

// ── categories ──
function renderCategories(ctx) {
  const c = C.cats,
    side = state.flowSide,
    sign = side === "out" ? -1 : 1;
  const pick = (arr) => {
    const map = new Map();
    for (const t of arr)
      if (Math.sign(t.v) === sign)
        map.set(
          t.cat ?? "none",
          (map.get(t.cat ?? "none") ?? 0) + Math.abs(t.v),
        );
    return map;
  };
  const now = pick(ctx.inRange),
    before = pick(ctx.prev);
  const total = sum([...now.values()]);
  const rows = [...now].sort((a, b) => b[1] - a[1]);
  put(
    c.actions,
    seg(
      [
        ["out", "Out"],
        ["in", "In"],
      ],
      side,
      (v) => {
        state.flowSide = v;
        renderCategories(ctx);
      },
      "Direction",
    ),
  );
  c.sub.textContent = `${money(total, ctx.cur, { whole: true })} across ${rows.length} categories · click to filter the ledger`;
  if (!rows.length)
    return put(
      c.body,
      h("div", { class: "empty-note" }, "Nothing in this period."),
    );
  const max = rows[0][1];
  put(
    c.body,
    h(
      "div",
      { class: "rows" },
      rows.map(([id, v], i) => {
        const name =
          id === "none" ? "Uncategorized" : (M.CAT.get(id) ?? `#${id}`);
        const b = before.get(id),
          d = ctx.prevValid && b ? v / b - 1 : null;
        const badUp = side === "out";
        return h(
          "button",
          {
            class: "row cat-row",
            type: "button",
            "aria-pressed": String(state.cat === id),
            onclick: () => {
              state.cat = state.cat === id ? null : id;
              renderCategories(ctx);
              renderLedger(ctx, true);
            },
            onpointermove: (ev) =>
              showTip(
                ev,
                name,
                [
                  {
                    color: "var(--s1)",
                    kind: "",
                    value: money(v, ctx.cur),
                    label: `${pct(v / total, 1)} of ${side === "out" ? "spending" : "income"}`,
                  },
                  ctx.prevValid
                    ? {
                        value: b ? money(b, ctx.cur) : "—",
                        label: "previous period",
                      }
                    : null,
                ].filter(Boolean),
              ),
            onpointerleave: hideTip,
          },
          h(
            "span",
            {
              class: "nm",
              style: id === "none" ? { fontStyle: "italic" } : null,
            },
            name,
          ),
          h(
            "div",
            { class: "track" },
            h("div", {
              class: "fill",
              style: {
                width: `${(v / max) * 100}%`,
                animationDelay: `${i * 30}ms`,
              },
            }),
          ),
          h("span", { class: "amt" }, money(v, ctx.cur, { whole: true })),
          h(
            "span",
            {
              class: `dl ${d == null || Math.abs(d) < 0.02 ? "muted" : d > 0 === badUp ? "bad-t" : "good-t"}`,
            },
            d == null ? (ctx.prevValid ? "new" : "") : spct(d),
          ),
        );
      }),
    ),
  );
}

// ── payee names, normalised (used to group recurring payments) ──
const normDesc = (d) =>
  (d ?? "")
    .toLowerCase()
    .replace(/\d{4,}/g, "")
    .replace(/[#*]+\s*\S*$/, "")
    .replace(/\s+/g, " ")
    .trim();
// ── calendar heatmap ──
function quantizer(values, n = 5) {
  const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
  const th = Array.from(
    { length: n - 1 },
    (_, i) => nz[Math.floor(((i + 1) / n) * nz.length)] ?? Infinity,
  );
  return (v) => (v <= 0 ? 0 : 1 + th.filter((t) => v > t).length);
}
// Unusually high = must clear BOTH tests, on the non-zero values:
//  1. Tukey's "far out" fence: above Q3 + 3·IQR;
//  2. a modified z-score (Iglewicz–Hoaglin) of at least Z_MIN on log(amount). Spending is skewed,
//     so on a log scale a big-but-normal day stays close to the rest and only true extremes stand out.
// Regular bills (detected recurring payments) are left out so rent day isn't flagged every month.
const Z_MIN = 3.0; // lower to flag more, raise to flag less
function outlierFence(values) {
  const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (nz.length < 12) return { fence: Infinity, med: NaN };
  const q = (p) => nz[Math.floor(p * (nz.length - 1))];
  const tukey = q(0.75) + 3 * (q(0.75) - q(0.25));
  const logs = nz.map(Math.log),
    m = median(logs),
    mad = median(logs.map((x) => Math.abs(x - m)));
  const zFence = mad > 0 ? Math.exp(m + Z_MIN * 1.4826 * mad) : Infinity;
  return { fence: Math.max(tukey, zFence), med: q(0.5) };
}
// red ring in the surface gap, with a hairline of surface between it and the fill
const alertMark = (x, y, w, hh) =>
  s("rect", {
    x: x - 1,
    y: y - 1,
    width: w + 2,
    height: hh + 2,
    rx: 3.5,
    fill: "none",
    stroke: "var(--alert)",
    "stroke-width": 2,
    "pointer-events": "none",
  });
const alertKey = () =>
  h(
    "span",
    { style: { marginLeft: "10px" } },
    h("i", {
      class: "key",
      style: {
        background: "var(--empty)",
        outline: "2px solid var(--alert)",
        outlineOffset: "1px",
        marginRight: "3px",
      },
    }),
    "unusually high",
  );
const isRegular = (ctx, t) =>
  t.desc != null && ctx.regular.has(normDesc(t.desc));
function renderCalendar(ctx) {
  const c = C.cal,
    spend = new Map(),
    cnt = new Map(),
    top = new Map();
  for (const t of ctx.inRange) {
    if (t.v >= 0) continue;
    spend.set(t.day, (spend.get(t.day) ?? 0) - t.v);
    cnt.set(t.day, (cnt.get(t.day) ?? 0) + 1);
    if (!top.has(t.day) || top.get(t.day).v > t.v) top.set(t.day, t);
  }
  const lvl = quantizer([...spend.values()]);
  const disc = new Map();
  // baseline = every day in your history (not just this range), so "unusual" doesn't shift with the range picker
  for (const t of ctx.flows)
    if (t.v < 0 && !isRegular(ctx, t))
      disc.set(t.day, (disc.get(t.day) ?? 0) - t.v);
  const { fence, med } = outlierFence([...disc.values()]);
  const hot = (d) => (disc.get(d) ?? 0) > fence;
  const nHot = [...disc.keys()].filter(
    (d) => d >= ctx.r0 && d <= ctx.r1 && hot(d),
  ).length;
  const zero = Math.max(0, ctx.len - spend.size);
  c.sub.textContent = `Daily spending · ${intf.format(zero)} no-spend day${zero === 1 ? "" : "s"}${nHot ? ` · ${nHot} unusually high` : ""} · click a day to see it`;
  put(
    c.actions,
    h(
      "div",
      { class: "legend" },
      "Less",
      [0, 1, 2, 3, 4, 5].map((i) =>
        h("i", {
          class: "key",
          style: { background: i ? `var(--b${i})` : "var(--empty)" },
        }),
      ),
      "More",
      M.trips.length
        ? h(
            "span",
            { style: { marginLeft: "10px" } },
            h("i", {
              class: "key dot",
              style: { background: "var(--ink)", width: "5px", height: "5px" },
            }),
            "away",
          )
        : null,
      nHot ? alertKey() : null,
    ),
  );
  const chart = h("div", { class: "chart" });
  put(c.body, chart);
  c.draw = () => {
    const W = chart.clientWidth || 800;
    const blocks = [];
    if (ctx.len <= 371) blocks.push([ctx.r0, ctx.r1, null]);
    else
      for (let yy = ymd(ctx.r0)[0]; yy <= ymd(ctx.r1)[0]; yy++)
        blocks.push([
          Math.max(ctx.r0, dayOf(yy, 0)),
          Math.min(ctx.r1, dayOf(yy + 1, 0) - 1),
          yy,
        ]);
    const L = 30;
    const maxWeeks = Math.max(
      ...blocks.map(([a, b]) =>
        Math.ceil((b - (a - ((((a + 3) % 7) + 7) % 7)) + 1) / 7),
      ),
    );
    const pitch = clamp(Math.floor((W - L) / maxWeeks), 7, 20),
      cell = pitch - 2;
    const blockH = 16 + pitch * 7 + 14;
    const svg = s("svg", {
      width: W,
      height: blockH * blocks.length,
      role: "img",
      "aria-label": "Calendar of daily spending",
    });
    blocks.forEach(([a, b, yr], bi) => {
      const g = s("g", { transform: `translate(0,${bi * blockH})` });
      const mon = a - ((((a + 3) % 7) + 7) % 7);
      if (yr != null)
        g.append(
          s(
            "text",
            { x: 0, y: 11, style: "font-weight:600;fill:var(--ink)" },
            yr,
          ),
        );
      for (const r of [0, 2, 4])
        g.append(s("text", { x: 0, y: 16 + r * pitch + cell - 1 }, WD[r]));
      for (let d = a; d <= b; d++) {
        const w = Math.floor((d - mon) / 7),
          r = (((d + 3) % 7) + 7) % 7,
          xx = L + w * pitch,
          yy = 16 + r * pitch;
        const [, , dd] = ymd(d);
        if (dd === 1 || (d === a && dd < 10))
          g.append(
            s(
              "text",
              {
                x: xx,
                y: yr != null ? 11 : 11,
                "text-anchor": "start",
                ...(yr != null && w < 3 ? { opacity: 0 } : {}),
              },
              fd(d, F.mon),
            ),
          );
        const v = spend.get(d) ?? 0,
          l = lvl(v);
        const rect = s("rect", {
          x: xx,
          y: yy,
          width: cell,
          height: cell,
          rx: 2.5,
          fill: l ? `var(--b${l})` : "var(--empty)",
          style: "cursor:pointer",
          stroke:
            state.day === d ? "var(--ink)" : hot(d) ? "var(--surface)" : "none",
          "stroke-width": 1.5,
        });
        rect.addEventListener("pointermove", (ev) => {
          const tp = top.get(d),
            tr = M.trips.find((t) => d >= t.start && d <= t.end);
          showTip(
            ev,
            fd(d, F.long),
            [
              {
                color: l ? `var(--b${l})` : "var(--empty)",
                kind: "",
                value: money(v, ctx.cur),
                label: `${cnt.get(d) ?? 0} purchase${cnt.get(d) === 1 ? "" : "s"}`,
              },
              tp
                ? {
                    value: money(-tp.v, ctx.cur),
                    label: tp.desc ?? "(no description)",
                  }
                : null,
            ].filter(Boolean),
            [
              hot(d)
                ? `▲ Unusually high · ${money(disc.get(d), ctx.cur, { whole: true })} outside regular bills, ${(disc.get(d) / med).toFixed(1)}× a typical day (${money(med, ctx.cur, { whole: true })})`
                : null,
              tr ? `Away · ${tzLabel(tr.off)}` : null,
            ]
              .filter(Boolean)
              .join(" · ") || null,
          );
        });
        rect.addEventListener("pointerleave", hideTip);
        rect.addEventListener("click", () => {
          state.day = state.day === d ? null : d;
          if (state.day != null && state.bar) {
            state.bar = null;
            C.cash.draw?.();
          }
          renderLedger(ctx, true);
          c.draw();
        });
        g.append(rect);
        if (hot(d)) g.append(alertMark(xx, yy, cell, cell));
        if (M.awayDays.has(d))
          g.append(
            s("circle", {
              cx: xx + cell / 2,
              cy: yy + cell / 2,
              r: Math.max(1.2, cell / 7),
              fill: l >= 4 ? "var(--surface)" : "var(--ink)",
              "pointer-events": "none",
            }),
          );
      }
      svg.append(g);
    });
    put(chart, svg);
  };
  c.draw();
}

// ── recurring payments ──
const CADENCES = [
  ["weekly", 7, 1, 52],
  ["fortnightly", 14, 2, 26],
  ["monthly", 30.44, 4, 12],
  ["quarterly", 91.3, 10, 4],
  ["half-yearly", 182.6, 18, 2],
  ["yearly", 365.25, 22, 1],
];
function detectRecurring(ctx) {
  const groups = new Map();
  for (const t of ctx.flows) {
    if (t.v >= 0 || !t.desc) continue;
    const k = normDesc(t.desc);
    (groups.get(k) ?? groups.set(k, []).get(k)).push(t);
  }
  const out = [];
  for (const [key, ts] of groups) {
    if (ts.length < 3) continue;
    const days = [...new Set(ts.map((t) => t.day))].sort((a, b) => a - b);
    if (days.length < 3) continue;
    const gaps = days.slice(1).map((d, i) => d - days[i]);
    const recent = gaps.slice(-8),
      mg = median(recent);
    const cad = CADENCES.find(([, p, tol]) => Math.abs(mg - p) <= tol);
    if (!cad) continue;
    const [name, period, tol, perYear] = cad;
    if (
      recent.filter((g) => Math.abs(g - period) <= tol * 1.25).length /
        recent.length <
      0.75
    )
      continue;
    if (days.length / ts.length < 0.8) continue; // many same-day repeats → not a subscription
    const amts = ts.slice(-8).map((t) => -t.v),
      ma = median(amts);
    if (
      amts.filter((a) => Math.abs(a - ma) <= ma * 0.2).length / amts.length <
      0.7
    )
      continue;
    const last = days.at(-1),
      since = M.lastDay - last;
    const status =
      since <= period + tol * 2
        ? "ok"
        : since <= period * 2.2 + tol
          ? "late"
          : "gone";
    if (status === "gone" && since > 400) continue;
    const latest = ts.at(-1);
    out.push({
      key,
      name: latest.desc,
      cad: name,
      period,
      amt: -latest.v,
      typ: ma,
      yearly: ma * perYear,
      last,
      next: Math.round(last + period),
      status,
      n: days.length,
      cat: latest.catName,
      first: days[0],
    });
  }
  return out.sort(
    (a, b) =>
      (a.status === "gone") - (b.status === "gone") || b.yearly - a.yearly,
  );
}
function renderRecurring(ctx) {
  const c = C.rec,
    list = ctx.recurring,
    active = list.filter((r) => r.status !== "gone");
  const yearly = sum(active, (r) => r.yearly);
  c.sub.textContent = list.length
    ? `≈ ${money(yearly, ctx.cur, { whole: true })} a year · ${money(yearly / 12, ctx.cur, { whole: true })} a month across ${active.length} active`
    : "Payments that repeat on a steady rhythm";
  if (!list.length)
    return put(
      c.body,
      h(
        "div",
        { class: "empty-note" },
        "No steady repeating payments found yet.",
      ),
    );
  const S = {
    ok: ["●", "Active"],
    late: ["▲", "Late"],
    gone: ["○", "Stopped?"],
  };
  put(
    c.body,
    h(
      "div",
      { class: "scrollbox" },
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", {}, "Payment"),
            h("th", {}, "Every"),
            h("th", { class: "r" }, "Amount"),
            h("th", { class: "r" }, "Per year"),
            h("th", {}, "Next"),
            h("th", {}, "Status"),
          ),
        ),
        h(
          "tbody",
          {},
          list.map((r) =>
            h(
              "tr",
              {
                class: r.status === "gone" ? "gone" : null,
                title: `${r.n} payments since ${fd(r.first)}${r.cat ? " · " + r.cat : ""}`,
              },
              h("td", {}, r.name),
              h("td", { class: "muted" }, r.cad),
              h("td", { class: "r" }, money(r.amt, ctx.cur)),
              h(
                "td",
                { class: "r" },
                r.status === "gone"
                  ? "—"
                  : money(r.yearly, ctx.cur, { whole: true }),
              ),
              h(
                "td",
                { class: "muted" },
                r.status === "gone"
                  ? `last ${fd(r.last, F.dm)}`
                  : fd(r.next, F.dm),
              ),
              h(
                "td",
                {},
                h(
                  "span",
                  { class: `status ${r.status}` },
                  h("i", { "aria-hidden": "true" }, S[r.status][0]),
                  S[r.status][1],
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

// ── ledger ──
const search = h("input", {
  type: "search",
  placeholder: "Search descriptions, categories, accounts, amounts… (regex)",
  "aria-label": "Search transactions",
});
const chipsEl = h("div", { style: { display: "contents" } });
const listEl = h("div", { class: "ledger-list" });
let ledgerCtx = null;
function renderLedger(ctx, fromUser = false) {
  ledgerCtx = ctx;
  const c = C.ledger;
  if (search.value !== state.search) search.value = state.search;
  let re = null;
  search.removeAttribute("aria-invalid");
  if (state.search) {
    try {
      re = new RegExp(state.search, "i");
    } catch {
      search.setAttribute("aria-invalid", "true");
    }
  }
  const rows = ctx.ledger.filter(
    (t) =>
      (state.cat == null || (t.cat ?? "none") === state.cat) &&
      (state.day == null || t.day === state.day) &&
      (state.bar == null ||
        (t.day >= state.bar.a &&
          t.day <= state.bar.b &&
          !t.returns && // the bars leave returns out, so the ledger does too
          (state.bar.side == null || (state.bar.side === "in" ? t.v > 0 : t.v < 0)))) &&
      (!re ||
        re.test(
          [
            t.desc ?? "",
            t.catName ?? "",
            t.acct.name,
            money(t.v, ctx.cur),
            (t.v / 10 ** ctx.cur.minor).toFixed(ctx.cur.minor),
          ].join("\n"),
        )),
  );
  rows.sort((a, b) => b.at - a.at || b.id - a.id);
  const inc = sum(rows, (t) => (t.v > 0 ? t.v : 0)),
    out = sum(rows, (t) => (t.v < 0 ? -t.v : 0));
  c.sub.textContent = `${intf.format(rows.length)} transactions · ${money(inc, ctx.cur, { whole: true })} in · ${money(out, ctx.cur, { whole: true })} out`;
  const uncats = ctx.ledger.filter((t) => t.cat == null && !t.transfer).length;
  put(
    chipsEl,
    state.cat != null
      ? h(
          "span",
          { class: "chip" },
          state.cat === "none" ? "Uncategorized" : M.CAT.get(state.cat),
          h(
            "button",
            {
              type: "button",
              "aria-label": "Clear category",
              onclick: () => {
                state.cat = null;
                renderCategories(ctx);
                renderLedger(ctx);
              },
            },
            "×",
          ),
        )
      : null,
    state.day != null
      ? h(
          "span",
          { class: "chip" },
          fd(state.day),
          h(
            "button",
            {
              type: "button",
              "aria-label": "Clear day",
              onclick: () => {
                state.day = null;
                C.cal.draw?.();
                renderLedger(ctx);
              },
            },
            "×",
          ),
        )
      : null,
    state.bar != null
      ? h(
          "span",
          { class: "chip" },
          state.bar.side
            ? `${state.bar.label} · money ${state.bar.side}`
            : state.bar.label,
          h(
            "button",
            {
              type: "button",
              "aria-label": "Clear period",
              onclick: () => {
                state.bar = null;
                C.cash.draw?.();
                renderLedger(ctx);
              },
            },
            "×",
          ),
        )
      : null,
    state.cat == null && uncats
      ? h(
          "button",
          {
            class: "chip nudge",
            type: "button",
            onclick: () => {
              state.cat = "none";
              renderCategories(ctx);
              renderLedger(ctx, true);
            },
          },
          `${uncats} uncategorized`,
        )
      : null,
  );
  const shown = rows.slice(0, state.limit);
  const frag = [];
  let curDay = null;
  for (const t of shown) {
    if (t.day !== curDay) {
      curDay = t.day;
      const dayRows = rows.filter((r) => r.day === t.day && !r.transfer);
      const net = sum(dayRows, (r) => r.v);
      frag.push(
        h(
          "div",
          { class: "dayhead" },
          h("span", {}, fd(t.day, F.long)),
          h(
            "span",
            { class: "num" },
            dayRows.length ? money(net, ctx.cur, { sign: true }) : "",
          ),
        ),
      );
    }
    frag.push(
      h(
        "div",
        { class: `tx${t.transfer ? " xfer" : ""}` },
        h("span", { class: "t" }, hhmm(t)),
        h(
          "span",
          { class: "d", title: t.desc ?? "" },
          t.transfer ? "⇄ " : "",
          t.desc ?? h("i", { class: "muted" }, "no description"),
          h("small", {}, t.acct.name),
        ),
        h(
          "span",
          { class: "m" },
          t.away
            ? h(
                "span",
                {
                  class: "pill tzb",
                  title: "Stamped outside your home time zone",
                },
                tzLabel(t.off),
              )
            : null,
          t.catName ? h("span", { class: "pill" }, t.catName) : null,
        ),
        h(
          "span",
          { class: `a${t.v > 0 && !t.transfer ? " in" : ""}` },
          money(t.v, ctx.cur, { sign: t.v > 0 }),
        ),
      ),
    );
  }
  if (rows.length > shown.length)
    frag.push(
      h(
        "div",
        { style: { textAlign: "center", padding: "14px" } },
        h(
          "button",
          {
            class: "ghost",
            type: "button",
            onclick: () => {
              state.limit += 300;
              renderLedger(ctx);
            },
          },
          `Show more (${intf.format(rows.length - shown.length)} left)`,
        ),
      ),
    );
  if (!rows.length)
    frag.push(h("div", { class: "empty-note" }, "No transactions match."));
  put(listEl, ...frag);
  if (fromUser) {
    const r = C.ledger.el.getBoundingClientRect();
    const jump = $("#jump");
    if (r.top > innerHeight * 0.8) {
      jump.textContent = `View ${intf.format(rows.length)} transaction${rows.length === 1 ? "" : "s"} ↓`;
      jump.onclick = () => {
        C.ledger.el.scrollIntoView({
          behavior: reduced ? "auto" : "smooth",
          block: "start",
        });
        jump.classList.remove("on");
      };
      jump.classList.add("on");
      clearTimeout(jump._t);
      jump._t = setTimeout(() => jump.classList.remove("on"), 5000);
    }
  }
}
search.addEventListener("input", () => {
  state.search = search.value;
  state.limit = 150;
  if (ledgerCtx) renderLedger(ledgerCtx);
});

// ───────────────────────── page assembly ─────────────────────────
function buildPage() {
  const main = $("#main");
  const kpis = h("section", {
    class: "card span-12 kpis reveal",
    style: { animationDelay: "60ms" },
  });
  C.kpis = { el: kpis };
  const ledger = card("ledger", "span-12", "Ledger");
  C.ledger.body.append(
    h(
      "div",
      { class: "ledger-tools" },
      h(
        "div",
        { class: "search" },
        s(
          "svg",
          {
            width: 15,
            height: 15,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2.2,
            "stroke-linecap": "round",
          },
          s("circle", { cx: 11, cy: 11, r: 7 }),
          s("path", { d: "M20 20l-3.5-3.5" }),
        ),
        search,
      ),
      chipsEl,
    ),
    listEl,
  );
  C.ledger.actions.append(
    h(
      "a",
      { class: "ghost", href: "money.html", style: { textDecoration: "none" } },
      "Full table →",
    ),
  );
  const sections = [
    card("hero", "span-12", null),
    kpis,
    card("cash", "span-8", "Cash flow"),
    card("pace", "span-4", "This month’s pace"),
    card("cats", "span-12", "Categories"),
    card("cal", "span-12", "Spending calendar"),
    card("rec", "span-12", "Recurring payments"),
    ledger,
  ];
  sections.forEach((el, i) => {
    if (!el.style.animationDelay)
      el.style.animationDelay = `${Math.min(i, 8) * 50}ms`;
  });
  put(main, ...sections);
}

function update() {
  persist();
  renderBar();
  const ctx = context();
  ctx.recurring = detectRecurring(ctx);
  ctx.regular = new Set(ctx.recurring.map((r) => r.key));
  renderHero(ctx);
  renderKpis(ctx);
  renderCashflow(ctx);
  renderPace(ctx);
  renderCategories(ctx);
  renderCalendar(ctx);
  renderRecurring(ctx);
  state.limit = 150;
  renderLedger(ctx);
}

let lastW = 0,
  raf = 0;
new ResizeObserver(() => {
  const w = $("#main").clientWidth;
  if (w === lastW) return;
  lastW = w;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    for (const c of Object.values(C)) c.draw?.();
  });
}).observe($("#main"));

// ───────────────────────── boot ─────────────────────────
try {
  const prog = $("#boot .prog div");
  const [curs, accts, cats, [{ n }]] = await Promise.all([
    q("SELECT id, code, minor_units FROM currency"),
    q("SELECT id, name, currency_id FROM account"),
    q("SELECT id, name FROM category"),
    q("SELECT count(*) AS n FROM txn"),
  ]);
  const raw = await loadTxns((k) => {
    prog.style.width = `${Math.min(100, (k / Math.max(1, n)) * 100)}%`;
  });
  M = buildModel(curs, accts, cats, raw);
  if (!M.T.length)
    throw new Error(
      "No transactions yet — add some to the txn table and reload.",
    );
  const counts = new Map();
  for (const t of M.T)
    counts.set(t.acct.cur.id, (counts.get(t.acct.cur.id) ?? 0) + 1);
  if (!counts.has(state.cur))
    state.cur = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  for (const id of state.off) if (!M.ACCT.has(id)) state.off.delete(id);
  buildPage();
  update();
} catch (e) {
  console.error(e);
  const boot = $("#boot");
  if (boot) {
    boot.classList.add("err");
    put(
      boot,
      h(
        "div",
        {},
        h("b", {}, "Couldn’t load the ledger"),
        h(
          "div",
          { class: "muted", style: { marginTop: "6px" } },
          String(e.message ?? e),
        ),
      ),
    );
  }
}
