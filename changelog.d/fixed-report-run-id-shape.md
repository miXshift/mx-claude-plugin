- **Checking on an Amazon report with something that is not a run id now stops at once.**
  When `report start` failed, an agent could carry on and check the report with a word
  it read off the screen, such as `None` or `IN_QUEUE`, and get back a blank "not found"
  over and over. `report poll` and `report get` now refuse anything that is not a run id
  before contacting MixShift, and say where the real one is: the `run_id` that
  `report start --json` returns, or, if it returned none, the start error to read instead.
