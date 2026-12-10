- **A numeric warehouse SellerID given to `--seller-id` on `amazon call`,
  `ads call`, `ads upload-image` and `amazon report start` / `run` is now
  refused before anything is sent.** These commands take the AmazonSellerID
  (merchant token) there, and no merchant token is all digits, so a number
  used to reach the service and come back as `merchant_not_found`. The CLI now
  stops with the rerun to use instead (`--legacy-seller-id <the same number>`),
  and each command's `--help` says the warehouse id goes in
  `--legacy-seller-id`. The SP-API, report, Ads and data-explore skills say the
  same.
