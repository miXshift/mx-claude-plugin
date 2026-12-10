- **The daily health check no longer reads a partly loaded day as a spend collapse.**
  When fewer campaigns than usual have loaded for a campaign type on the analysis day,
  the check now says the data is incomplete for that campaign type and names the dates, shows that
  day's spend, ad sales and ACoS as unavailable instead of $0.00, and makes no spend,
  ACoS or TACoS call for it. A new completeness check compares each campaign type's
  campaigns per day with its own last two weeks, so it also catches a gap that builds
  over several days rather than dropping to zero at once. Days that loaded in full
  are reported as before.
