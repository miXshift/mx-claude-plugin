# SQL templates for mx-dsp-plan

**BLUF: every query here was run in production AMC. Replace the `{PLACEHOLDERS}`,
dry-run first, and read `mx-amazon-amc` for the dialect and output rules.**

These are reporting queries (measurement tables, aggregated output). Audience
queries are in `audience-templates.md`. Shopper ids never reach the final
`SELECT`; rows built from too few shoppers come back blank (suppressed).

## Placeholders

| Placeholder | What to put there | Source |
|---|---|---|
| `{AS_OF}` | The last complete day, e.g. `DATE '2026-12-13'` | Today minus one or two days (AMC lags) |
| `{START_12M}`, `{START_90D}` | 12 months and 90 days before `{AS_OF}` | Computed |
| `{COUNTRY_FILTER}` | Retail Purchases: `COALESCE(NULLIF(currency_code, ''), 'USD') = 'USD' AND COALESCE(marketplace_name, '') NOT IN ('AMAZON_CA', 'AMAZON_MX')` (use the names the country check returns) | `mx-amazon-amc` "One country per answer" |
| `{LINE_CASE}` | A `CASE` over `UPPER(asin_name)` that returns the product line, most specific first; or join an ASIN-to-line `VALUES` map | Item labels, sub-brands or titles; confirm with the user |
| `{BRAND_LIKE}` | `st LIKE '%brandname%' OR st LIKE '%misspelling%'`, minus known false matches | `brand_terms` in brand context |
| `{CATEGORY_LIKE}` | `st LIKE '%electrolyte%' OR ...` for the category the brand sells in | The user; Search Query Performance top terms |
| `{COMPETITOR_LIKE}` | Competitor brand names | Brand context or the user |
| `{DSP_COUNTRY}` | `'US'` (or the brand's country) | The brand's market |

## 1. Where DSP served (audit)

```sql
SELECT iso_country_code, line_item_type, creative_type,
  SUM(impressions) AS impressions,
  SUM(total_cost) / 100000.0 AS spend,
  COUNT(DISTINCT user_id) AS users
FROM dsp_impressions
WHERE impression_date_utc >= {START_12M}
GROUP BY 1, 2, 3
```

`total_cost` is in 1/100,000 of the currency. A tactic with most spend outside
`{DSP_COUNTRY}` is unproven for that market, not failed.

## 2. Stage pools and their profile

The pools CTE is reused by every persona query; keep it identical across runs.

```sql
WITH p AS (
  SELECT user_id, purchase_id, purchase_date_utc AS pd, {LINE_CASE} AS line
  FROM amazon_retail_purchases
  WHERE user_id IS NOT NULL AND {COUNTRY_FILTER} AND purchase_date_utc >= {START_12M}
),
u AS (
  SELECT user_id, COUNT(DISTINCT purchase_id) AS n_orders, MAX(pd) AS last_pd
         -- add one MAX(CASE WHEN line = 'X' THEN pd END) AS last_x per line,
         -- and one MAX(CASE WHEN line = 'X' THEN 1 ELSE 0 END) AS has_x per line
  FROM p GROUP BY 1
),
sa AS (
  SELECT user_id,
    MAX(CASE WHEN {BRAND_LIKE} THEN 1 ELSE 0 END) AS brand,
    MAX(CASE WHEN {CATEGORY_LIKE} THEN 1 ELSE 0 END) AS cat,
    MAX(CASE WHEN {COMPETITOR_LIKE} THEN 1 ELSE 0 END) AS comp
  FROM (SELECT user_id, LOWER(customer_search_term) AS st, event_date_utc FROM sponsored_ads_traffic
        WHERE user_id IS NOT NULL AND customer_search_term IS NOT NULL) t
  WHERE event_date_utc >= {START_90D}
  GROUP BY 1
),
engaged AS (  -- needs conversions_all; without it use conversions (ad-attributed only)
  SELECT DISTINCT user_id FROM conversions_all
  WHERE user_id IS NOT NULL AND event_date_utc >= {START_90D}
    AND event_subtype IN ('detailPageView', 'shoppingCart', 'moveToCart', 'saveForLater', 'wishList', 'searchConversion')
),
pools AS (
  SELECT 'a buyers 12m' AS pool, user_id FROM u
  UNION ALL SELECT 'b repeat 2+', user_id FROM u WHERE n_orders >= 2
  UNION ALL SELECT 'c one order 30d+', user_id FROM u WHERE n_orders = 1 AND DATE_DIFF({AS_OF}, last_pd) >= 30
  UNION ALL SELECT 'd lapsed 180-365d', user_id FROM u WHERE DATE_DIFF({AS_OF}, last_pd) >= 180
  -- e/f: due to reorder per line: last_x between the line's window (30-120 days is a starting point; use the measured window)
  -- g/h: single-line buyers: has_x = 1 AND has_y = 0
  UNION ALL SELECT 'i engaged, no buy', e.user_id FROM engaged e LEFT JOIN u ON e.user_id = u.user_id WHERE u.user_id IS NULL
  UNION ALL SELECT 'j brand searchers, no buy', sa.user_id FROM sa LEFT JOIN u ON sa.user_id = u.user_id WHERE sa.brand = 1 AND u.user_id IS NULL
  UNION ALL SELECT 'k category searchers, no buy', sa.user_id FROM sa LEFT JOIN u ON sa.user_id = u.user_id WHERE sa.cat = 1 AND sa.brand = 0 AND u.user_id IS NULL
),
dsp AS (SELECT DISTINCT user_id FROM dsp_impressions WHERE user_id IS NOT NULL AND iso_country_code = {DSP_COUNTRY} AND impression_date_utc >= {START_90D}),
f AS (
  SELECT pl.pool, pl.user_id,
    CASE WHEN d.user_id IS NULL THEN 0 ELSE 1 END AS dsp_reached,
    COALESCE(sa.brand, 0) AS brand, COALESCE(sa.comp, 0) AS comp, CASE WHEN sa.user_id IS NULL THEN 0 ELSE 1 END AS saw_search_ad
  FROM pools pl LEFT JOIN dsp d ON pl.user_id = d.user_id LEFT JOIN sa ON pl.user_id = sa.user_id
)
SELECT pool, COUNT(DISTINCT user_id) AS users, SUM(dsp_reached) AS dsp_reached_90d,
  SUM(saw_search_ad) AS saw_search_ad_90d, SUM(brand) AS brand_search, SUM(comp) AS competitor_search
FROM f GROUP BY 1
```

Search pools only contain searches where the brand's sponsored ad served (AMC
sees the search term only then). Say so wherever the numbers appear.

**Customer-list overlap** (an uploaded list, e.g. a D2C export) is its own
query: reuse the pools CTE, then
`SELECT pool, COUNT(DISTINCT pl.user_id), COUNT(DISTINCT l.user_id) FROM pools pl LEFT JOIN {UPLOADED_TABLE} l ON pl.user_id = l.user_id GROUP BY 1`.
Joining the list into the wide profile above blanked every buyer pool in
production.

## 3. Segment membership by pool (the trait index)

```sql
-- pools CTE from section 2, then:
seg AS (
  SELECT 'IM' AS t, user_id, segment_id FROM audience_segments_amer_inmarket
  UNION ALL SELECT 'LS', user_id, segment_id FROM audience_segments_amer_lifestyle
),
x AS (
  SELECT pl.pool, s.t, s.segment_id, COUNT(DISTINCT pl.user_id) AS users
  FROM pools pl JOIN seg s ON pl.user_id = s.user_id GROUP BY 1, 2, 3
),
md AS (SELECT segment_id, MAX(segment_name) AS segment_name, MAX(category_path) AS category_path FROM segment_metadata GROUP BY 1)
SELECT x.pool, x.t, md.segment_name, md.category_path, x.users
FROM x LEFT JOIN md ON x.segment_id = md.segment_id
WHERE x.users >= 300
```

Index of pool A against pool B for a segment = (users in A with it / size of A)
/ (users in B with it / size of B). Pool sizes come from section 2. Several
segment ids share a name: keep the largest count per pool and name before
dividing, or names collide and produce indexes in the hundreds. Ignore segments
under 4% of the pool.

## 4. Population baseline (optional, about 3 hours)

```sql
WITH seg AS (
  SELECT 'IM' AS t, user_id, segment_id FROM audience_segments_amer_inmarket
  UNION ALL SELECT 'LS', user_id, segment_id FROM audience_segments_amer_lifestyle
),
x AS (SELECT t, segment_id, COUNT(DISTINCT user_id) AS users FROM seg GROUP BY 1, 2),
tot AS (SELECT 'ALL' AS t, COUNT(DISTINCT user_id) AS users FROM seg),
md AS (SELECT segment_id, MAX(segment_name) AS segment_name, MAX(category_path) AS category_path FROM segment_metadata GROUP BY 1)
SELECT x.t, md.segment_name, md.category_path, x.users FROM x LEFT JOIN md ON x.segment_id = md.segment_id
UNION ALL SELECT t, 'TOTAL distinct users in any segment', '-', users FROM tot
```

The total counts ids across the region's segment lists (ids, not people, and
more than one country). Every active-shopper pool reads high against it, so
divide each trait's raw index by the pool's median raw index across segments
holding at least 0.5% of the base: 1.0x then means "as common as in an average
active shopper". Results expire 24 hours after the run; fetch them promptly.

## 5. Repurchase timing by line and pack

```sql
WITH p AS (
  SELECT user_id, purchase_date_utc AS pd, {LINE_CASE} AS line, {PACK_CASE} AS pack, purchase_units_sold AS units
  FROM amazon_retail_purchases WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
),
d AS (SELECT user_id, line, pd, MAX(pack) AS pack, SUM(units) AS units FROM p GROUP BY 1, 2, 3),
n AS (SELECT user_id, line, pd, pack, units, LEAD(pd) OVER (PARTITION BY user_id, line ORDER BY pd) AS next_pd FROM d),
a AS (
  SELECT line, pack,
    CASE WHEN next_pd IS NULL OR DATE_DIFF(next_pd, pd) > 365 THEN 'z none in 365d'
         WHEN DATE_DIFF(next_pd, pd) <= 28 THEN 'a 0-28'
         WHEN DATE_DIFF(next_pd, pd) <= 56 THEN 'b 29-56'
         WHEN DATE_DIFF(next_pd, pd) <= 90 THEN 'c 57-90'
         WHEN DATE_DIFF(next_pd, pd) <= 180 THEN 'd 91-180'
         ELSE 'e 181-365' END AS gap,
    user_id
  FROM n WHERE pd BETWEEN {ANCHOR_START} AND {ANCHOR_END}   -- anchors at least 365 days before {AS_OF}
)
SELECT line, pack, gap, COUNT(user_id) AS purchases, COUNT(DISTINCT user_id) AS users FROM a GROUP BY 1, 2, 3
```

Run the window from at least 365 days before `{ANCHOR_START}` so every anchor
has a full lookahead. Finer buckets give medians; seasonal lines show a second
bump at 181 to 365 days.

## 6. Holdout balance check (run before relying on the holdout)

```sql
WITH p AS (SELECT user_id, purchase_date_utc AS pd FROM amazon_retail_purchases WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}),
u AS (
  SELECT user_id,
    MAX(CASE WHEN pd < {SPLIT_DATE} THEN pd END) AS last_pd,
    MAX(CASE WHEN pd >= {SPLIT_DATE} AND pd < {AS_OF} THEN 1 ELSE 0 END) AS bought_after
  FROM p WHERE pd >= {LOOKBACK_START} GROUP BY 1
),
g AS (
  SELECT user_id, bought_after,
    CASE WHEN MOD(DAY(last_pd), 5) = 0 THEN 'holdout' ELSE 'target' END AS grp
  FROM u WHERE last_pd IS NOT NULL
)
SELECT grp, COUNT(DISTINCT user_id) AS users, SUM(bought_after) AS bought_after FROM g GROUP BY 1
```

Pass if the two groups buy at nearly the same rate (in production: 12.1% vs
12.2%) and the holdout is 18% to 20% of shoppers. AMC refuses hashing a user id
and comparing it with a literal, so a day-of-month rule is the practical split.

## 7. Audience sizing (before any build)

For each planned audience, write the same logic on the measurement tables with
explicit dates, tag each shopper with the holdout rule on its anchor date, and
return `audience, grp, COUNT(...)`. Anything under 2,000 shoppers in total
cannot be built: fold it into a broader audience or widen its window.

## 8. Store page outcomes (optional)

```sql
WITH pu AS (
  SELECT user_id, page_title, MIN(event_date_utc) AS first_view, SUM(dwell_time) AS dwell,
    MAX(CASE WHEN ingress_type = '4' THEN 1 ELSE 0 END) AS from_ad
  FROM amazon_brand_store_page_views
  WHERE user_id IS NOT NULL AND event_date_utc >= {START_12M} GROUP BY 1, 2
),
p AS (SELECT user_id, purchase_date_utc AS pd FROM amazon_retail_purchases WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}),
f AS (
  SELECT pu.user_id, pu.page_title, pu.from_ad, pu.dwell,
    MAX(CASE WHEN DATE_DIFF(pu.first_view, p.pd) BETWEEN 1 AND 365 THEN 1 ELSE 0 END) AS prior_buyer,
    MAX(CASE WHEN DATE_DIFF(p.pd, pu.first_view) BETWEEN 0 AND 14 THEN 1 ELSE 0 END) AS bought14
  FROM pu LEFT JOIN p ON pu.user_id = p.user_id GROUP BY 1, 2, 3, 4
)
SELECT page_title, prior_buyer, from_ad, COUNT(*) AS visitors, SUM(bought14) AS buyers14, AVG(dwell) AS avg_dwell
FROM f GROUP BY 1, 2, 3
```

`ingress_type` 4 is an ad, 2 the product page byline. Many store views come from
shoppers AMC cannot identify (no user id); they count in views but not visitors.
Compare persona or story pages with product pages on new visitors from ads.
Story pages typically hold attention longer and convert less in two weeks;
judge them on 30-day new-to-brand buyers and on what retargeting recovers.
