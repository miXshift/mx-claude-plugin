-- ID: MPR-01
-- Purpose: VC monthly ad totals from daily campaignmetric, all campaign
--          types, for current, prior, and prior-year months. Source for
--          blended ACOS, MoM/YoY deltas, and channel mix in
--          monthly-performance-report.
-- Params: :seller_id, :curr_month, :prior_month, :prior_year_month
-- Consumers: monthly-performance-report (VC path)
-- Tier: 1
--
-- Ad metrics always come from campaignmetric, never from a monthly rollup
-- table. No CampaignType filter: every campaign type MixShift holds is
-- included. Sales and orders sum the Sales and Orders columns, which the
-- platform writes per row with the proper attribution window already
-- applied (for a vendor account that is 14-day on every row).
-- The three params are month-start dates (YYYY-MM-01). The caller passes
-- three explicit months rather than a range so prior-year alignment is
-- exact even when month length differs. Each month is a half-open range on
-- DateTime so the column stays free of functions in WHERE. A value that is
-- not a month start gives a partial month labeled by calendar month. A month
-- with no ad rows returns no row.

SELECT
    CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME) AS DateTime,
    ROUND(SUM(Cost),  2) AS total_spend,
    ROUND(SUM(Sales), 2) AS total_ad_sales,
    SUM(Orders) AS total_orders,
    SUM(Clicks) AS total_clicks
FROM campaignmetric
WHERE SellerID = :seller_id
  AND (   (DateTime >= :curr_month       AND DateTime < DATE_ADD(:curr_month,       INTERVAL 1 MONTH))
       OR (DateTime >= :prior_month      AND DateTime < DATE_ADD(:prior_month,      INTERVAL 1 MONTH))
       OR (DateTime >= :prior_year_month AND DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
GROUP BY CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME)
ORDER BY DateTime DESC;
