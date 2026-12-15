-- ID: LIB-BRAND-SALES-01
-- Purpose: Daily Seller Central sales for ONE sub-brand label at SKU grain,
--          from business_reports_dpst_sku with each SKU's own mws_items.Brand,
--          next to the remainder (no label, other labels), the SKU-table
--          total, the account total from business_reports_dpst_date, and the
--          label's own ad spend (campaign.Brand). The TACOS sales and spend
--          for a label-scoped (bound) sub-brand. Monthly twin: LIB-BRAND-SALES-02.
-- Params: :seller_id, :start_date, :end_date, :retail_brand_label,
--         :ads_brand_label
--         (dates are inclusive days, 'YYYY-MM-DD'; :retail_brand_label is
--          context.yaml binding.retail_label.value; :ads_brand_label is
--          binding.ads_label.value, or NULL when the binding has none, and
--          then brand_ad_spend and brand_ad_sales come back NULL)
-- Consumers: mx-daily-health-check (prefetch, bound brands only),
--            mx-max-report, mx-portfolio-quick-scan, mx-data-explore
--            (Pattern 3c), read on demand
-- Tier: 1
--
-- Grain: SKU. Each business_reports_dpst_sku row is one SKU's sales for one
-- day, and it takes the Brand of that SKU's own mws_items row (latest
-- dtUpdatedOn, tie-broken on ID, so exactly one row per SKU). Two SKUs of one
-- ASIN can carry different Brand values; at SKU grain each keeps its own
-- label. An ASIN-grain read (Pattern 3c's one-row-per-ASIN join, or the
-- Report Max retail segment) gives the whole ASIN one label, so the two reads
-- can put the same sales under different labels. Say which grain a figure
-- uses.
--
-- Nothing is dropped. Sales of a SKU with no mws_items row, or whose Brand is
-- NULL or blank, are unmapped_sales; sales under any other label are
-- other_label_sales. brand_sales + unmapped_sales + other_label_sales =
-- sku_table_sales on every day. InCatalog is not filtered: a SKU that sold
-- and is no longer listed still counts under its label.
--
-- account_sales_dpst_date is the day table's SalesAmount, the account-wide
-- figure the TACOS skills use for an unbound brand. Compare it with
-- sku_table_sales over the window: within about 0.5% the two tables agree;
-- a gap that sits in the last few days is a reporting lag. Quote the gap.
--
-- brand_ad_spend and brand_ad_sales are campaignmetric joined to campaign on
-- campaign.Brand = :ads_brand_label, the same label column DHC-09 reads.
--
-- Rows: one per day that has a row in either sales table or label spend.
-- Sum the days for any window (T-1, T-7, T-30, MTD).
--
-- Grain check (optional): ASINs whose SKUs carry more than one label, which
-- is where SKU and ASIN grain disagree:
--   SELECT m.ASIN, COUNT(DISTINCT m.Brand) AS labels
--   FROM mws_items m
--   WHERE m.SellerID = :seller_id AND m.Brand IS NOT NULL AND m.Brand <> ''
--   GROUP BY m.ASIN HAVING COUNT(DISTINCT m.Brand) > 1;

SELECT
    k.day                                                         AS day,
    ROUND(COALESCE(sk.brand_sales, 0), 2)                         AS brand_sales,
    COALESCE(sk.brand_units, 0)                                   AS brand_units,
    ROUND(COALESCE(sk.unmapped_sales, 0), 2)                      AS unmapped_sales,
    ROUND(COALESCE(sk.other_label_sales, 0), 2)                   AS other_label_sales,
    ROUND(COALESCE(sk.sku_table_sales, 0), 2)                     AS sku_table_sales,
    ROUND(dt.account_sales, 2)                                    AS account_sales_dpst_date,
    CASE WHEN :ads_brand_label IS NULL THEN NULL
         ELSE ROUND(COALESCE(sp.brand_ad_spend, 0), 2) END        AS brand_ad_spend,
    CASE WHEN :ads_brand_label IS NULL THEN NULL
         ELSE ROUND(COALESCE(sp.brand_ad_sales, 0), 2) END        AS brand_ad_sales
FROM (
    SELECT DATE(x.DateTime) AS day
    FROM business_reports_dpst_sku x
    WHERE x.SellerID = :seller_id
      AND x.DateTime >= :start_date
      AND x.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
    UNION
    SELECT DATE(y.DateTime) AS day
    FROM business_reports_dpst_date y
    WHERE y.SellerID = :seller_id
      AND y.DateTime >= :start_date
      AND y.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
    UNION
    SELECT DATE(cm.DateTime) AS day
    FROM campaignmetric cm
    JOIN campaign cc ON cm.CampaignID = cc.ID
    WHERE cm.SellerID = :seller_id
      AND cc.Brand = :ads_brand_label
      AND cm.DateTime >= :start_date
      AND cm.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
) k
LEFT JOIN (
    SELECT
        s.day,
        SUM(CASE WHEN mi.Brand = :retail_brand_label THEN s.Amount ELSE 0 END)       AS brand_sales,
        SUM(CASE WHEN mi.Brand = :retail_brand_label THEN s.UnitsOrdered ELSE 0 END) AS brand_units,
        SUM(CASE WHEN mi.ID IS NULL OR mi.Brand IS NULL OR TRIM(mi.Brand) = ''
                 THEN s.Amount ELSE 0 END)                                           AS unmapped_sales,
        SUM(CASE WHEN mi.Brand IS NOT NULL AND TRIM(mi.Brand) <> ''
                  AND mi.Brand <> :retail_brand_label
                 THEN s.Amount ELSE 0 END)                                           AS other_label_sales,
        SUM(s.Amount)                                                                AS sku_table_sales
    FROM (
        SELECT
            r.SellerID,
            r.Sku,
            DATE(r.DateTime)    AS day,
            SUM(r.Amount)       AS Amount,
            SUM(r.UnitsOrdered) AS UnitsOrdered
        FROM business_reports_dpst_sku r
        WHERE r.SellerID = :seller_id
          AND r.DateTime >= :start_date
          AND r.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
        GROUP BY r.SellerID, r.Sku, DATE(r.DateTime)
    ) s
    LEFT JOIN (
        SELECT
            u.SellerID,
            u.Sku,
            (SELECT m.ID
             FROM mws_items m
             WHERE m.SellerID = u.SellerID AND m.SKU = u.Sku
             ORDER BY m.dtUpdatedOn DESC, m.ID DESC
             LIMIT 1)            AS item_id
        FROM (
            SELECT DISTINCT q.SellerID, q.Sku
            FROM business_reports_dpst_sku q
            WHERE q.SellerID = :seller_id
              AND q.DateTime >= :start_date
              AND q.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
        ) u
    ) lb ON lb.SellerID = s.SellerID AND lb.Sku = s.Sku
    LEFT JOIN mws_items mi ON mi.ID = lb.item_id
    GROUP BY s.day
) sk ON sk.day = k.day
LEFT JOIN (
    SELECT DATE(d.DateTime) AS day, SUM(d.SalesAmount) AS account_sales
    FROM business_reports_dpst_date d
    WHERE d.SellerID = :seller_id
      AND d.DateTime >= :start_date
      AND d.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
    GROUP BY DATE(d.DateTime)
) dt ON dt.day = k.day
LEFT JOIN (
    SELECT DATE(c.DateTime) AS day, SUM(c.Cost) AS brand_ad_spend, SUM(c.Sales) AS brand_ad_sales
    FROM campaignmetric c
    JOIN campaign cp ON c.CampaignID = cp.ID
    WHERE c.SellerID = :seller_id
      AND cp.Brand = :ads_brand_label
      AND c.DateTime >= :start_date
      AND c.DateTime < DATE_ADD(:end_date, INTERVAL 1 DAY)
    GROUP BY DATE(c.DateTime)
) sp ON sp.day = k.day
ORDER BY k.day;
