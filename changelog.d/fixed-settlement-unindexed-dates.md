- **Settlement queries are steered to the date column that is fast.** `spapi_settlement`
  has three date columns, and a filter on `Posted-date` or `Deposit-date` reads the whole
  table, so fee and settlement audits on large sellers could run into the 60 second
  limit however short the date range. `mixshift data describe spapi_settlement` now says
  to filter on `Posted-date-time` with the numeric seller id, one month at a time on large
  sellers, and notes that `Posted-date` can fall one day later, which can move rows near
  a month boundary.
