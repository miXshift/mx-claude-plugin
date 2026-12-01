-- ID: MPR-03
-- Purpose: VC monthly revenue and units from vendor_sales_manufacturing_asin
--          for current, prior, and prior-year months. Pairs with MPR-01:
--          its ops figure is the revenue side of TACOS and revenue
--          comparisons in monthly-performance-report.
-- Params: :seller_id, :curr_month, :prior_month, :prior_year_month
-- Consumers: monthly-performance-report (VC path)
-- Tier: 1
--
-- Source: vendor_sales_manufacturing_asin, the standing Vendor Central ops
-- table (ordered basis). Column names: DateTime, OrderedRevenueAmount,
-- OrderedUnits.
-- The three params are month-start dates (YYYY-MM-01), the same ones MPR-01
-- takes. Each month is a half-open range on DateTime so the column stays
-- free of functions in WHERE. A value that is not a month start gives a
-- partial month labeled by calendar month. A month with no sales rows
-- returns no row.

SELECT
    CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME) AS DateTime,
    ROUND(SUM(OrderedRevenueAmount), 2) AS ops,
    SUM(OrderedUnits) AS units
FROM vendor_sales_manufacturing_asin
WHERE SellerID = :seller_id
  AND (   (DateTime >= :curr_month       AND DateTime < DATE_ADD(:curr_month,       INTERVAL 1 MONTH))
       OR (DateTime >= :prior_month      AND DateTime < DATE_ADD(:prior_month,      INTERVAL 1 MONTH))
       OR (DateTime >= :prior_year_month AND DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
GROUP BY CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME)
ORDER BY DateTime DESC;
