- **A data pull that finds nothing now says so instead of reporting success.** When
  every query in a skill's data pull comes back with no rows, the pull used to say
  "Prefetch complete" and the skill carried on as if it had data, so you got an
  empty result with no explanation. It now says the pull found no data, names the
  empty queries, and lists what to check (brand and account, date window, whether
  the data source is turned on and pulled, account type). The search term data pull
  and search term harvest stop there and tell you, rather than reporting an empty
  analysis as done. A pull where only some queries are empty still runs, and now
  names the empty ones.
