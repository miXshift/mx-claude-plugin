- **Long ids in a request body are no longer rounded.** An 18-digit campaign, ad
  group, keyword or target id written as a plain number in `--body` or
  `--body-file` (on `ads call`, `amazon call` and `walmart ads call`) used to be
  rounded before it was sent, so Amazon or Walmart could answer "not found" or
  silently match nothing. Such ids are now sent with every digit exact. Ids
  written in quotes were never affected.
