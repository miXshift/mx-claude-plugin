- **`context push` and `context pull` can now act on one file with `--doc`.** For example,
  `mixshift context pull --brand <slug> --doc research --force` takes your team's research and leaves your
  edits to `context.yaml` alone. When a file is in conflict, the message now gives the exact command for that file.
