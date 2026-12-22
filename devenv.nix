{ pkgs, config, ... }:

{
  env.DB_NAME = builtins.baseNameOf config.devenv.root;
  env.DATABASE_URL = "sqlite:${config.devenv.root}/data/data.sqlite3";

  packages = [
    pkgs.litestream
    pkgs.sqlite-utils
    pkgs.duckdb
  ];

  processes.datasette.exec = ''
    exec docker compose -p "$DB_NAME" -f "$DEVENV_ROOT/compose.yaml" up
  '';

  processes.litestream.exec = ''
    exec litestream replicate -config "$DEVENV_ROOT/litestream.yml"
  '';
}
