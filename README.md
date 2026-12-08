# sqlite base

A template for a project built around one SQLite database, `data.sqlite3`: datasette to
browse it, litestream to back it up to `~/backup/$DB_NAME/`.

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
