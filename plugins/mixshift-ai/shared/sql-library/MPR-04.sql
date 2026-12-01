-- ID: MPR-04
-- Purpose: SC monthly revenue and units from business_reports_dpst_date.
--          Pairs with MPR-02: its ops figure is the revenue side of TACOS
--          and revenue comparisons in monthly-performance-report.
-- Params: :seller_id, :prior_month_start, :current_month_end, :prior_year_month
-- Consumers: monthly-performance-report (SC path)
-- Tier: 1
--
-- Source: business_reports_dpst_date, the standing Seller Central ops table
-- (one row per day). Column names: DateTime, SalesAmount,
-- UnitsOrdered. Sums them with no further filter, the same way CS-02 and
-- CS-18 do. The window is the same one MPR-02 takes: the reported month and
-- the month before it, plus the same month one year earlier (half-open range
-- from :prior_year_month, a month-start date). A month with no sales rows
-- returns no row.

SELECT
    DATE_FORMAT(DateTime, '%Y-%m') AS month,
    ROUND(SUM(SalesAmount), 2) AS ops,
    SUM(UnitsOrdered) AS units
FROM business_reports_dpst_date
WHERE SellerID = :seller_id
  AND (   (DateTime >= :prior_month_start AND DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
       OR (DateTime >= :prior_year_month  AND DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
GROUP BY DATE_FORMAT(DateTime, '%Y-%m')
ORDER BY month;
