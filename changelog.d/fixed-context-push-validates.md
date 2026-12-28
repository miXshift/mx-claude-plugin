- **Sharing a brand context now refuses a context.yaml that does not validate.** `context push`, `context sync`
  and the automatic share after an edit check the file first. Broken YAML or a value the brand context does not
  allow is reported with what is wrong and where, the file is not shared, and the command exits with an error.
  Teammates keep the last good copy. `--force` does not skip this check. Other brand files in the same run are
  still shared.
