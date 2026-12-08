{ pkgs, config, ... }:

{
  env.DB_NAME = builtins.baseNameOf config.devenv.root;

  packages = [
    pkgs.litestream
    pkgs.sqlite-utils
  ];

  # Tab completion for sqlite-utils (bash).
  enterShell = ''
    if [[ $- == *i* ]]; then
      eval "$(_SQLITE_UTILS_COMPLETE=bash_source sqlite-utils)"

      # Click offers no command names, because `query` is the default command.
      _sqlite_utils_commands=$(sqlite-utils --help |
        awk '/^Commands:/ { f = 1; next } f && /^  [a-z]/ { sub(/\*$/, "", $1); print $1 }')
      _sqlite_utils_complete() {
        if [[ $COMP_CWORD == 1 && $2 != -* ]]; then
          COMPREPLY=($(compgen -W "$_sqlite_utils_commands" -- "$2"))
          # Not a command: complete a database path for the default `query`.
          [[ $COMPREPLY ]] || compopt -o default
        else
          _sqlite_utils_completion "$@"
        fi
      }
      complete -o nosort -F _sqlite_utils_complete sqlite-utils
    fi
  '';

  processes.datasette.exec = ''
    exec docker compose -p "$DB_NAME" -f "$DEVENV_ROOT/compose.yaml" up
  '';

  processes.litestream.exec = ''
    exec litestream replicate -config "$DEVENV_ROOT/litestream.yml"
  '';
}
