-- ID: LIB-PT-01
-- Purpose: Price-test comparison at the ASIN level. Compares total
--          ordered product sales, units, and sessions between a "test"
--          window and a "prior" window for a title pattern (a word from
--          the tested product line's titles, e.g. '%Lavender%').
-- Params: :seller_id, :title_pattern, :prior_start, :prior_end,
--         :test_start, :test_end
-- Consumers: mx-daily-health-check (price-test sub-section),
--            mx-monthly-report (price-test section), both only when
--            context.yaml::structural_events includes an active
--            price_test event
-- Tier: 1
--
-- Source: business_reports_dpst_sku — total ordered product sales
-- (organic + ad). Do NOT use business_reports_dpst_item (legacy/dormant,
-- last data 2021). Do NOT compute CVR at the ASIN level from a window that
-- starts before 2026-01-01: before that date the table generally has rows
-- only on days a SKU sold, so sessions there are sessions on selling days
-- (survivorship bias). From 2026-01-01 it also carries a traffic-only row
-- (blank Sku, normally 0 units) for each product-day with traffic and no
-- orders, landing about two days after the day itself, so a window on
-- or after that date that ends two days back has the product's sessions on
-- every day with traffic, once the one-time fill has finished (still
-- running as of 2026-12-28); the latest day or two are selling days only. A
-- prior window before 2026-01-01 against a test window after it does not
-- compare like sessions. From 2026-01-01 the query can also return ASINs
-- with 0 units in both windows (traffic only): drop them before any
-- ASP-based classification. A traffic-only row takes its title from the
-- catalog; the title pattern below matches per row, so a row whose title is
-- blank or does not match is left out.
--
-- One row per ASIN that has a row in either window, with each product's
-- sessions counted once per day. Amazon reports sessions per product
-- (ASIN); this SKU-level table repeats them on each of the product's SKU
-- rows for the day, while Amount and UnitsOrdered are each SKU's own. So
-- the inner level takes one row per (SellerID, ChildAsin, day): MAX of
-- Sessions, SUM of Amount and UnitsOrdered. The outer level adds the days
-- up per ASIN and window. The title pattern is matched per SKU row, so a
-- product's SKUs whose titles do not match are left out; Title is one of
-- the matching titles.

SELECT
    MAX(d.Title) AS Title,
    d.ChildAsin,
    SUM(CASE WHEN d.DateTime BETWEEN :prior_start AND :prior_end
             THEN d.Amount        ELSE 0 END) AS sales_prior,
    SUM(CASE WHEN d.DateTime BETWEEN :test_start  AND :test_end
             THEN d.Amount        ELSE 0 END) AS sales_test,
    SUM(CASE WHEN d.DateTime BETWEEN :prior_start AND :prior_end
             THEN d.UnitsOrdered  ELSE 0 END) AS units_prior,
    SUM(CASE WHEN d.DateTime BETWEEN :test_start  AND :test_end
             THEN d.UnitsOrdered  ELSE 0 END) AS units_test,
    SUM(CASE WHEN d.DateTime BETWEEN :prior_start AND :prior_end
             THEN d.Sessions      ELSE 0 END) AS sessions_prior,
    SUM(CASE WHEN d.DateTime BETWEEN :test_start  AND :test_end
             THEN d.Sessions      ELSE 0 END) AS sessions_test
FROM (
    SELECT
        s.SellerID,
        s.ChildAsin,
        DATE(s.DateTime)    AS DateTime,
        MAX(s.Title)        AS Title,
        SUM(s.Amount)       AS Amount,
        SUM(s.UnitsOrdered) AS UnitsOrdered,
        MAX(s.Sessions)     AS Sessions
    FROM business_reports_dpst_sku s
    WHERE s.SellerID = :seller_id
      AND s.Title LIKE :title_pattern
      AND (s.DateTime BETWEEN :prior_start AND :prior_end
           OR s.DateTime BETWEEN :test_start AND :test_end)
    GROUP BY s.SellerID, s.ChildAsin, DATE(s.DateTime)
) d
GROUP BY d.ChildAsin
ORDER BY sales_test DESC, d.ChildAsin;
