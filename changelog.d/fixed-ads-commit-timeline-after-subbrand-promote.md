- **Ads changes show on the brand timeline again after a sub-brand
  promote.** Once a sub-brand was promoted out of a brand, both brands listed
  the same seller account, so an Ads change committed from the CLI for that
  account was left off the timeline. It now goes to one brand by the same rule
  the server uses: the brand that reads the whole account, or, when every
  brand on the account reads only its own label, the brand that was set up
  first (the one the others were promoted out of). Two brands that both read
  the whole account still get nothing, as before.
