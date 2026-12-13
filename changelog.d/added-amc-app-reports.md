- **Claude can run the AMC app's tested reports and quote the app's own numbers.**
  Ask a question an AMC app report answers (new-to-brand customers, cost per new
  customer, audience overlap) and Claude runs that report for your advertiser with
  the same query, definitions and country as the app, then answers from the app's
  tiles and tables with a link to the run. The run shows in the app's Reports list
  as "Run from Claude" with your name, so your team can open, share or re-run it.
  A run is started once: if its answer is lost on the way back, Claude asks you to
  check the Reports list instead of starting a second one. When no report fits,
  Claude writes its own AMC query and says so. New commands: `mixshift amc reports`,
  `mixshift amc report run`, `mixshift amc report get` and `mixshift amc report csv`.
