- **Brand context and timeline events no longer split across two names.**
  `mixshift context push --brand` and `mixshift timeline add --brand` now check the
  slug against the brands your team has registered before writing. A slug that is not
  registered (for example one made from a brand's display name) is refused, nothing is
  written, and the message names the closest registered slugs. A brand's exact display
  name, in any case, still works and writes to its registered slug. If the brand really
  is new, add `--force` to write anyway. Pushing every brand at once now skips folders
  that are not registered and names them in one warning.
