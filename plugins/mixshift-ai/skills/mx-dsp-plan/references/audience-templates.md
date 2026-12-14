# Audience templates by stage

**BLUF: one rule-based audience per stage line, one lookalike for prospecting,
and one holdout audience excluded on every line. Each template below compiled
and built in production; replace the `{PLACEHOLDERS}`, size, compile-check,
preview, and create only on the user's yes.**

Rules that apply to every template (from `mx-amazon-amc`):

- Read only `_for_audiences` tables. `SELECT user_id` is the whole output.
- The window is the lookback: `timeWindowStart` / `timeWindowEnd` with
  `timeWindowRelative: "TRUE"`. No date arithmetic in the SQL; a cut inside the
  window uses `SECONDS_BETWEEN(<ts>, BUILT_IN_PARAMETER('TIME_WINDOW_END'))`.
- `refreshRateDays` 1 (daily) for line audiences; 0 (once) for the holdout.
- At least 2,000 shoppers or Amazon fails the build after it runs.
- Lookalike seeds cover at most the last 90 days.
- `advertiserId` is the DSP advertiser (destination), as a string; `countryCode`
  for global DSP advertisers.

`END` below stands for `BUILT_IN_PARAMETER('TIME_WINDOW_END')`; write it out in
the real query. `{COUNTRY_FILTER}`, `{LINE_CASE}`, `{BRAND_LIKE}` and
`{CATEGORY_LIKE}` are as in `sql-templates.md` (with `asin_name` on the audience
table).

## Naming

`[Brand] | STAGE | PERSONA | rule | window`, for example
`[Brand] | REORDER | ALL | line X due 30-120d | no S&S`. Amazon adds "AMC " in
front in DSP, so never start a name with "AMC". Reuse the instance's existing
pattern if it has one.

## REORDER: due to reorder on one line, not on Subscribe & Save

Window: the line's reorder window end (e.g. 120 days). Needs `conversions_all`
for the Subscribe & Save exclusion; without it, drop that join and say so.

```sql
WITH r AS (
  SELECT user_id, purchase_dt_utc AS t, {LINE_CASE} AS line
  FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
),
u AS (
  SELECT user_id, MIN(SECONDS_BETWEEN(t, END)) AS s_last,
    MIN(CASE WHEN line = '{LINE}' THEN SECONDS_BETWEEN(t, END) END) AS s_line
  FROM r GROUP BY user_id
),
sns AS (SELECT DISTINCT user_id FROM conversions_all_for_audiences WHERE user_id IS NOT NULL AND sns_subscription_id IS NOT NULL)
SELECT u.user_id FROM u LEFT JOIN sns ON u.user_id = sns.user_id
WHERE u.s_line >= {WINDOW_START_DAYS} * 86400 AND u.s_last >= {WINDOW_START_DAYS} * 86400 AND sns.user_id IS NULL
```

## WINBACK: one order 30+ days ago or lapsed, still carrying a training trait

Window: 365 days. The trait list comes from the loyalty sign in Phase 5 (what
repeat buyers have that one-order buyers lack); without it, drop the join, and
expect a much larger, weaker audience.

```sql
WITH r AS (
  SELECT user_id, purchase_id, purchase_dt_utc AS t
  FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
),
u AS (SELECT user_id, COUNT(DISTINCT purchase_id) AS n, MIN(SECONDS_BETWEEN(t, END)) AS s_last FROM r GROUP BY user_id),
trn AS (SELECT DISTINCT user_id FROM audience_segments_amer_inmarket_for_audiences WHERE segment_name IN ({LOYALTY_SEGMENTS}))
SELECT u.user_id FROM u JOIN trn ON u.user_id = trn.user_id
WHERE (u.n = 1 AND u.s_last >= 30 * 86400) OR u.s_last >= 180 * 86400
```

## XSELL: bought line A, never line B, nothing in the last 14 days

Window: 365 days. One audience per direction.

```sql
WITH r AS (
  SELECT user_id, purchase_dt_utc AS t, {LINE_CASE} AS line
  FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
),
u AS (
  SELECT user_id, MIN(SECONDS_BETWEEN(t, END)) AS s_last,
    MAX(CASE WHEN line = '{LINE_A}' THEN 1 ELSE 0 END) AS has_a,
    MAX(CASE WHEN line = '{LINE_B}' THEN 1 ELSE 0 END) AS has_b
  FROM r GROUP BY user_id
)
SELECT user_id FROM u WHERE has_a = 1 AND has_b = 0 AND s_last >= 14 * 86400
```

## CONSIDER: viewed, carted, saved, searched or visited the store; no purchase

Window: 365 days (for the purchase exclusion); engagement cut to 30 days. Needs
`conversions_all` to include shoppers who never saw an ad; on
`conversions_for_audiences` the audience is ad-exposed only. Store visitors are
usually too few for their own audience, so they sit here.

```sql
WITH ev AS (
  SELECT user_id FROM conversions_all_for_audiences
  WHERE user_id IS NOT NULL AND event_subtype IN ('detailPageView', 'shoppingCart', 'moveToCart', 'saveForLater', 'wishList', 'searchConversion')
    AND SECONDS_BETWEEN(event_dt_utc, END) <= 30 * 86400
  UNION
  SELECT user_id FROM amazon_brand_store_page_views_for_audiences
  WHERE user_id IS NOT NULL AND SECONDS_BETWEEN(event_dt_utc, END) <= 30 * 86400
),
b AS (SELECT DISTINCT user_id FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL)
SELECT DISTINCT ev.user_id FROM ev LEFT JOIN b ON ev.user_id = b.user_id WHERE b.user_id IS NULL
```

## PROSPECT by persona: category searchers carrying a persona trait

Window: 365 days; searches cut to 90 days. One audience per persona. These start
from category searches where the brand's sponsored ad served.

```sql
WITH sa AS (
  SELECT user_id, LOWER(customer_search_term) AS st FROM sponsored_ads_traffic_for_audiences
  WHERE user_id IS NOT NULL AND customer_search_term IS NOT NULL AND SECONDS_BETWEEN(event_dt_utc, END) <= 90 * 86400
),
s AS (
  SELECT user_id, MAX(CASE WHEN {BRAND_LIKE} THEN 1 ELSE 0 END) AS brand,
    MAX(CASE WHEN {CATEGORY_LIKE} THEN 1 ELSE 0 END) AS cat
  FROM sa GROUP BY user_id
),
seg AS (
  SELECT DISTINCT user_id FROM audience_segments_amer_inmarket_for_audiences WHERE segment_name IN ({PERSONA_IM_SEGMENTS})
  UNION SELECT DISTINCT user_id FROM audience_segments_amer_lifestyle_for_audiences WHERE segment_name IN ({PERSONA_LS_SEGMENTS})
),
b AS (SELECT DISTINCT user_id FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL)
SELECT s.user_id FROM s JOIN seg ON s.user_id = seg.user_id LEFT JOIN b ON s.user_id = b.user_id
WHERE s.cat = 1 AND s.brand = 0 AND b.user_id IS NULL
```

## PROSPECT lookalike: modeled from repeat buyers

`amc.create_lookalike_audience`, window the last 90 days, reach `SIMILAR` (or
`MOST_SIMILAR` for a tighter first test). Seed:

```sql
SELECT user_id FROM amazon_retail_purchases_for_audiences
WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
GROUP BY user_id HAVING COUNT(DISTINCT purchase_id) >= 2
```

## NEW: first order in the last 14 days (welcome test), with its own holdout

Window: 379 days (365 plus 14), so "first" means none in the year before.
First-time buyers arrive daily, so this line holds out inside its own audience
on the first-order day.

```sql
WITH p AS (
  SELECT user_id, purchase_dt_utc AS t, purchase_day_utc AS d
  FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL AND {COUNTRY_FILTER}
),
f AS (SELECT user_id, MIN(t) AS ft, MAX(SECONDS_BETWEEN(t, END)) AS s_first FROM p GROUP BY user_id),
k AS (
  SELECT f.user_id FROM f JOIN p ON p.user_id = f.user_id AND p.t = f.ft
  WHERE f.s_first <= 14 * 86400 GROUP BY f.user_id HAVING MIN(p.d) NOT IN (5, 10, 15, 20, 25, 30)
)
SELECT user_id FROM k
```

## HOLDOUT: about 19% of every pool, excluded on every line

Window: 365 days. `refreshRateDays: 0`, built the day before the period, so the
held-back group is a fixed snapshot. Amazon deactivates a run-once audience after
30 days; for a quarter, build one per month. Buyers are anchored on their last
order day, non-buyers on their last view, search or store visit.

```sql
WITH p AS (SELECT user_id, purchase_dt_utc AS t, purchase_day_utc AS d FROM amazon_retail_purchases_for_audiences WHERE user_id IS NOT NULL),
pl AS (SELECT user_id, MAX(t) AS lt FROM p GROUP BY user_id),
hb AS (
  SELECT pl.user_id FROM pl JOIN p ON p.user_id = pl.user_id AND p.t = pl.lt
  GROUP BY pl.user_id HAVING MIN(p.d) IN (5, 10, 15, 20, 25, 30)
),
ev AS (
  SELECT user_id, event_dt_utc AS t, event_day_utc AS d FROM conversions_all_for_audiences
  WHERE user_id IS NOT NULL AND total_units_sold IS NULL AND SECONDS_BETWEEN(event_dt_utc, END) <= 90 * 86400
  UNION ALL SELECT user_id, event_dt_utc, EXTRACT(DAY FROM event_dt_utc) FROM amazon_brand_store_page_views_for_audiences
  WHERE user_id IS NOT NULL AND SECONDS_BETWEEN(event_dt_utc, END) <= 90 * 86400
  UNION ALL SELECT user_id, event_dt_utc, event_day_utc FROM sponsored_ads_traffic_for_audiences
  WHERE user_id IS NOT NULL AND customer_search_term IS NOT NULL AND SECONDS_BETWEEN(event_dt_utc, END) <= 90 * 86400
),
el AS (SELECT user_id, MAX(t) AS lt FROM ev GROUP BY user_id),
hn AS (
  SELECT el.user_id FROM el JOIN ev ON ev.user_id = el.user_id AND ev.t = el.lt
  LEFT JOIN pl ON el.user_id = pl.user_id WHERE pl.user_id IS NULL
  GROUP BY el.user_id HAVING MIN(ev.d) IN (5, 10, 15, 20, 25, 30)
)
SELECT user_id FROM hb UNION SELECT user_id FROM hn
```

Exclude it on every DSP line. Automated campaigns that cannot take an exclusion
(Performance+) either sit out the period or their overlap makes every read
understate lift; say which on the page.
