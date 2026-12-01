-- ID: MPR-02
-- Purpose: SC monthly ad totals computed from daily campaignmetric with
--          attribution-window CASE (SP=7day, SB/SD=14day). Aggregates to
--          calendar month for blended ACOS and MoM and YoY trend: the
--          reported month, the month before it, and the same month one
--          year earlier.
-- Params: :seller_id, :prior_month_start, :current_month_end, :prior_year_month
-- Consumers: monthly-performance-report (SC path)
-- Tier: 1
--
-- The CASE block is the canonical SC attribution window rule. Do not
-- change without updating context.yaml::attribution_rule.per_campaign_type
-- in every client — the two must stay in lockstep.
--
-- :prior_year_month is a month-start date (YYYY-MM-01). The prior-year month
-- is a half-open range so the column stays free of functions in WHERE. A
-- month with no rows returns no row.

SELECT
    DATE_FORMAT(DateTime, '%Y-%m') AS month,
    SUM(Cost) AS ad_spend,
    SUM(CASE
        WHEN CampaignType = 'sponsoredProducts' THEN AttributedSales7day
        ELSE AttributedSales14day
    END) AS ad_sales,
    SUM(CASE
        WHEN CampaignType = 'sponsoredProducts' THEN AttributedConversions7day
        ELSE AttributedConversions14day
    END) AS orders
FROM campaignmetric
WHERE SellerID = :seller_id
  AND (   (DateTime >= :prior_month_start AND DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
       OR (DateTime >= :prior_year_month  AND DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
GROUP BY DATE_FORMAT(DateTime, '%Y-%m')
ORDER BY month;
