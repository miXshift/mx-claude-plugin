- **Internal: usage telemetry now records the command you ran, even after a leading option.**
  A command line that started with an option such as `--json` or `--data-dir` used to
  be counted under that option instead of the command (`mixshift --json data query`
  counted as `--json`). The command field now holds the command and its subcommand
  (`data` and `query`). This affects MixShift's own usage telemetry only and is
  invisible to your workflows; the full redacted command line is recorded as before.
