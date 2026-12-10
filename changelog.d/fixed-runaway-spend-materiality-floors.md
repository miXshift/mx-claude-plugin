- **The runaway spend check no longer lists keywords that spent pennies with no
  orders.** Its zero-conversion list compared each keyword only with its own
  average, so a keyword that usually spends cents a day was flagged for spending
  under a dollar, and an ordinary zero-order day counted as a problem. A keyword is
  now listed only when it spent at least 5 yesterday (in your account's currency)
  and its clicks would normally have brought in at least one order at its 30-day
  conversion rate. Both numbers are on the calibration card, where you can change
  them, and the report says how many keywords fell under them. The spend and ACoS
  spike check now uses your account's sensitivity settings the way they are
  stored, as percentile levels applied across your keywords, and it also leaves
  out keywords under the spend minimum (skill 0.3.2).
