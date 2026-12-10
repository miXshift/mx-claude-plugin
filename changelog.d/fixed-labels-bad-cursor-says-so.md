- **A labels search with a bad or stale `--cursor` now says the cursor is the
  problem.** A cursor from another account or another search, or one that has
  expired, used to fail as a plain "bad request" that an assistant could re-send
  over and over. The message now names the cursor and says to run the search
  again without `--cursor` (or add `--all` to read every page), and the
  `mx-labels` skill tells your assistant never to reuse a cursor across accounts
  or searches. The failure record also keeps the reason (never the cursor).
