- **A report that Amazon cancelled now says so, instead of looking like a failure.** Amazon
  cancels a report when it has no data for the request and window (or when a report it allows once
  in a set period was already requested). The plugin used to show the same
  failure line for that as for a report Amazon could not generate. It now prints the status under
  the failure (`status: CANCELLED`, or `report_status` and `reason` in `--json`), and Claude tells
  you why it was cancelled rather than reporting an error or an access problem.
