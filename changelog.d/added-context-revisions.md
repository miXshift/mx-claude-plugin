- **You can now look back at earlier versions of a brand's shared context.**
  `mixshift context revisions --brand <slug>` lists each saved version of a
  brand's context.yaml (or another doc with `--doc`), newest first, with who
  saved it, when, and through which app. `mixshift context pull --brand <slug>
  --rev <n>` shows one earlier version, or saves it to a file with `--out`, and
  `mixshift context diff --brand <slug> --rev <n>` shows what changed since then.
  None of them changes your team's shared copy. To put an earlier version back,
  save it over your local copy and publish it with `mixshift context push`: it
  becomes the newest version, and the earlier versions are all kept. These
  commands need the MixShift service update that adds revision history; until
  it is live they say so and change nothing.
