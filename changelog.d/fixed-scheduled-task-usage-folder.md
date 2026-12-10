- **A scheduled task's usage events now come from its own MixShift folder.** When a
  scheduled task's first step finds your MixShift folder in a fresh session, or a command
  is pointed at a folder with `--data-dir`, the plugin's usage events and the once-only
  usage notice now use that folder's settings. Before, each run could count as a new
  anonymous install, and a folder where you had turned usage tracking off could still
  send events from the session's temporary home.
