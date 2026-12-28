-- ID: LIB-TRAFFIC-01
-- Purpose: Sessions, page views, units and sales per ASIN for ONE Seller
--          Central seller over a date range, from business_reports_dpst_sku,
--          with each product's traffic counted once per day. Also the unit
--          session % and page-view-weighted Buy Box % over the days the
--          product has a row (see "How to read the days" below before
--          quoting them).
-- Params: :seller_id, :start_date, :end_date, :asin
--         (:asin is a single ASIN, or NULL for every ASIN of the seller;
--          the dates are inclusive days, 'YYYY-MM-DD')
-- Consumers: mx-data-explore (ad-hoc traffic by ASIN)
-- Tier: 1
--
-- Grain of business_reports_dpst_sku: one row per SKU per day. Amazon
-- reports traffic per product (ASIN): Sessions, PageViews,
-- BuyBoxPercentage, SessionPercentage, PageViewsPercentage and their
-- Browser / MobileApp variants. The SKU-level report repeats them on each
-- of the product's SKU rows for the day, while UnitsOrdered, Amount and
-- TotalOrderItems (and their B2B twins) are each SKU's own. So the inner
-- level takes one row per (SellerID, ChildAsin, day): MAX of the traffic
-- columns, SUM of the sales columns. The outer level adds the days up per
-- ASIN. Buy Box % is weighted by page views over those daily rows
-- (BuyBoxPercentage is stored as a fraction, 0.9 = 90%). Unit session % is
-- recomputed from the sums; UnitSessionPercentage is per SKU and is never
-- averaged.
-- How to read the days. Which days have a row depends on the period:
--  * From 2026-01-01 the table also carries a traffic-only row for each
--    product-day that had traffic and no orders: Sku is blank (''),
--    UnitsOrdered, Amount and the other sales columns are normally 0, and
--    Sessions, PageViews, BuyBoxPercentage and the other traffic columns
--    are that day's figures for the product (the title comes from the
--    catalog and can be blank). A product-day that already has a SKU row
--    gets no traffic-only row, so each day is still counted once. The
--    traffic-only rows for a day land about two days after the day itself (its SKU rows come the next day), so
--    the latest day or two have SKU rows only (selling days). End a range
--    two days back, as business_reports_dpst_date windows do, or treat the
--    latest day as selling days only.
--  * Before 2026-01-01 the SKU-level report from Amazon lists a product only
--    on days a SKU sold, and those days are generally the only rows:
--    sessions there are sessions on selling days. A seller connected after
--    2026-12-09 can have traffic-only rows for its whole initial pull, up
--    to 13 months back. Per seller, count the rows with Sku = '' in the
--    window to see which case you have.
-- So the columns unit_session_pct_row_days and buy_box_pct_row_days are the
-- product's rates over the days it has a row. For a range on or after
-- 2026-01-01 and ending two days back that is every day with traffic, once
-- the one-time fill has finished (still running as of 2026-12-28). A
-- range that starts before 2026-01-01 mixes the two: selling days only for
-- the earlier part, so for that part they read high for slow sellers (a day
-- the product lost the Buy Box and sold nothing has no row). Quote them as
-- rates over the days with a row, and for a range that crosses 2026-01-01
-- split it at that date or say so.
-- days_with_row is the number of days with a row: from 2026-01-01 every day
-- with traffic (once the fill has finished), except the latest day or two; before that, the selling
-- days. days_with_sales is the days with units above 0, days_in_range the
-- requested days (which can run past the latest day loaded). A short
-- days_with_row next to days_in_range means days without traffic, or days
-- not loaded yet. For all days before 2026-01-01, pull the Sales and
-- Traffic report at CHILD grain (mx-amazon-report). The sum over ASINs need
-- not equal the account's sessions: for account sessions and conversion use
-- business_reports_dpst_date. Any filter on Sku or SKU-level ratio must
-- allow for the blank-SKU rows.
-- LIMIT 500 returns the top ASINs by sessions: totals over the result are
-- not account totals. Raise it or page for a full list.

SELECT
    d.ChildAsin                                                   AS asin,
    MAX(d.Title)                                                  AS title,
    SUM(d.Sessions)                                               AS sessions,
    SUM(d.PageViews)                                              AS page_views,
    SUM(d.UnitsOrdered)                                           AS units,
    ROUND(SUM(d.Amount), 2)                                       AS sales,
    ROUND(100 * SUM(d.UnitsOrdered) / NULLIF(SUM(d.Sessions), 0), 2)
                                                                  AS unit_session_pct_row_days,
    ROUND(100 * SUM(d.BuyBoxPercentage * d.PageViews)
          / NULLIF(SUM(d.PageViews), 0), 1)                       AS buy_box_pct_row_days,
    COUNT(*)                                                      AS days_with_row,
    SUM(CASE WHEN d.UnitsOrdered > 0 THEN 1 ELSE 0 END)           AS days_with_sales,
    DATEDIFF(:end_date, :start_date) + 1                          AS days_in_range
FROM (
    SELECT
        s.SellerID,
        s.ChildAsin,
        DATE(s.DateTime)          AS day,
        MAX(s.Title)              AS Title,
        MAX(s.Sessions)           AS Sessions,
        MAX(s.PageViews)          AS PageViews,
        MAX(s.BuyBoxPercentage)   AS BuyBoxPercentage,
        SUM(s.UnitsOrdered)       AS UnitsOrdered,
        SUM(s.Amount)             AS Amount
    FROM business_reports_dpst_sku s
    WHERE s.SellerID = :seller_id
      AND s.DateTime BETWEEN :start_date AND :end_date
      AND (:asin IS NULL OR s.ChildAsin = :asin)
    GROUP BY s.SellerID, s.ChildAsin, DATE(s.DateTime)
) d
GROUP BY d.ChildAsin
ORDER BY sessions DESC, asin
LIMIT 500;
