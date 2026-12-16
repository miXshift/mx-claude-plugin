- **A retired client no longer has to keep live targets.** `accounts[].status`
  in a brand's context.yaml now accepts `retired`. When every account of a
  brand is retired, `mixshift brand validate` and every skill accept the brand
  with its ACoS target and TACoS goal removed, as they already did for revenue
  targets. `mixshift brand retire` now says the targets stay as written and how
  to clear them. Minimum version: teammates who open a brand marked retired
  need this release or later. An older plugin reports that brand's context as
  invalid on a pull and keeps its local copy unchanged.
