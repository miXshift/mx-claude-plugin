- **Asking for a brand's context by its name no longer ends in an internal error.**
  `mixshift brand context resolve` now takes a brand's display name as well as its slug,
  in any case. When the name matches no brand, or more than one, it stops with a usage
  error that lists the slugs to pass instead, rather than an "unsafe brand slug" crash.
  A slug works exactly as before.
