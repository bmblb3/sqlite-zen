# sqlite base

A template for a project built around SQLite databases in the repo root: datasette to
browse them, litestream to back up `data.sqlite3` to `~/backup/$DB_NAME/`.

Datasette serves every `*.db`, `*.sqlite` and `*.sqlite3` file in the repo root (not
subfolders), each at `/<file-stem>` (e.g. `data.sqlite3` → `/data`). It scans at startup,
so restart it (`devenv up`) after creating a new database. Name DuckDB files `*.duckdb`,
not `*.db`: a non-SQLite file with those extensions stops datasette from starting.

`$DB_NAME` is the repo folder's name; datasette is served at
`http://$DB_NAME.localhost:8080` through Traefik, on the `traefik_default` Docker network.

Plots: HTML files in `plots/` are served at `http://$DB_NAME.localhost:8080/plots/<file>.html`;
query `/data.json?_shape=array&sql=...` and draw with [Observable Plot](https://observablehq.com/plot/).

```sh
git clone <this-repo> my-project && cd my-project
git remote rename origin template
devenv shell
sqlite-utils create-database data.sqlite3
devenv up
```

Restore as of a time in the last 30 days:

```sh
litestream restore -o /tmp/old.sqlite3 -timestamp 2026-12-07T18:00:00Z \
  "file://$HOME/backup/$DB_NAME/data.sqlite3"
```
