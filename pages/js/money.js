const query = (sql) =>
  fetch("/data.json?_shape=array&sql=" + encodeURIComponent(sql)).then((r) =>
    r.json(),
  );

const rows = await query(`--sql
SELECT
    t.datetime_local AS date,
    a.name AS account,
    t.amount,
    cu.code AS currency,
    cu.minor_units,
    t.description,
    c.name AS category
FROM txn t
JOIN account a ON a.id = t.account_id
JOIN currency cu ON cu.id = a.currency_id
LEFT JOIN category c ON c.id = t.category_id
ORDER BY t.at DESC, t.id DESC
`);

const fmts = {};
const major = (r) => r.amount / 10 ** r.minor_units;
const money = (r) =>
  (fmts[r.currency] ??= new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: r.currency,
    minimumFractionDigits: r.minor_units,
    maximumFractionDigits: r.minor_units,
  })).format(major(r));

for (const r of rows)
  r._text = [
    r.date,
    r.account,
    money(r),
    r.description ?? "",
    r.category ?? "",
  ].join("\n");

const groupings = {
  "No grouping": false,
  Account: "account",
  Category: (r) => r.category ?? "(uncategorized)",
  Month: (r) => r.date.slice(0, 7),
  Year: (r) => r.date.slice(0, 4),
};

const pick = document.createElement("select");
pick.append(...Object.keys(groupings).map((k) => new Option(k, k)));

const search = Object.assign(document.createElement("input"), {
  type: "search",
  placeholder: "Regex…",
});

const el = document.createElement("div");
document.body.append(pick, search, el);

const table = new Tabulator(el, {
  data: rows,
  height: "80vh",
  layout: "fitColumns",
  columns: [
    { title: "Date", field: "date", width: 170 },
    { title: "Account", field: "account" },
    {
      title: "Amount",
      field: "amount",
      hozAlign: "right",
      sorter: (a, b, ra, rb) => major(ra.getData()) - major(rb.getData()),
      formatter: (cell) => {
        const r = cell.getData();
        cell.getElement().classList.toggle("in", r.amount > 0);
        return document.createTextNode(money(r));
      },
    },
    { title: "Description", field: "description" },
    { title: "Category", field: "category" },
  ],
  groupBy: false,
  groupHeader: (key, count, data) => {
    const sums = {};
    for (const r of data)
      (sums[r.currency] ??= { ...r, amount: 0 }).amount += r.amount;
    return document.createTextNode(
      [key, `${count} txns`, ...Object.values(sums).map(money)].join(" · "),
    );
  },
});

pick.addEventListener("change", () => table.setGroupBy(groupings[pick.value]));

search.addEventListener("input", () => {
  search.removeAttribute("aria-invalid");
  if (!search.value) return table.clearFilter();
  let re;
  try {
    re = new RegExp(search.value, "im");
  } catch {
    return search.setAttribute("aria-invalid", "true");
  }
  table.setFilter((r) => re.test(r._text));
});
