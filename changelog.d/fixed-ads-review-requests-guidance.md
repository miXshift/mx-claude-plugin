- **The Amazon Ads skill now explains how to build Review Requests
  campaigns.** It gives the order (campaign, ad groups, targets, ads) and
  says that Review Requests ads go through `sp.create_review_request_ads`,
  never `sp.create_product_ads`, which fails on every item in a Review
  Requests ad group. Each ASIN is one `ads[]` item, and many may share one ad
  group, so all the child ASINs of a variation can go in together.
