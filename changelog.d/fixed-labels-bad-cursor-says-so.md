- **A labels search that keeps paging after the last page now stops with a plain
  message.** Passing `null`, `none` or an empty value as `--cursor` (what a
  script does when it feeds the last page's empty `next_cursor` back in) is now
  refused on your machine with "There is no next page", before any call, in
  `labels search`, `drift` and `changes`. A cursor from another account or
  search now fails with a message that names the cause and says to start again
  without it, and the `mx-labels` skill tells your assistant to use `--all`,
  never to write its own paging loop, and to stop at the first failure. The
  failure record keeps the reason (never the cursor).
