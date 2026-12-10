- **A query the warehouse refuses for a bad value now says what is wrong with
  it.** A wrong date literal, a GROUP BY that does not cover a selected column,
  or a LIMIT inside an IN subquery used to fail as an unnamed error. It now fails
  as `query_invalid`, and a bad date or time value names the literal. When one
  literal holds two dates, such as `'2026-10-01 2026-10-18'`, the message says to
  quote each date separately, so your assistant fixes the query instead of
  running it again.
