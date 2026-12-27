- **A brand context doc that has diverged from your team's copy is no longer silent.** When
  both your copy and the team's had changed, automatic sync left the doc alone (by design) and
  said nothing, so edits could sit unshared for weeks. Now a command that
  reads a brand's context and finds a diverged doc prints one line naming the brand and the doc, with
  `mixshift context status --brand <brand>` to see what differs. A save that could not share a
  diverged doc says so instead of staying quiet. In Claude Code, a new session also lists any brand
  with a diverged doc, or whose last save did not reach the team, from this computer's sync records.
