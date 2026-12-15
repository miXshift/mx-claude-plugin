-- ID: LIB-BRAND-SALES-02
-- Purpose: Monthly twin of LIB-BRAND-SALES-01: Seller Central sales for ONE
--          sub-brand label at SKU grain (business_reports_dpst_sku with each
--          SKU's own mws_items.Brand), the remainder (no label, other
--          labels), the SKU-table total, the account total from
--          business_reports_dpst_date, and the label's ad spend
--          (campaign.Brand), per month over MPR-04's window: the reported
--          month and the month before it, plus the same month a year earlier.
-- Params: :seller_id, :prior_month_start, :current_month_end,
--         :prior_year_month, :retail_brand_label, :ads_brand_label
--         (:ads_brand_label is NULL when the binding has no ads label, and
--          then brand_ad_spend and brand_ad_sales come back NULL)
-- Consumers: mx-monthly-report (prefetch, bound brands only)
-- Tier: 1
--
-- Grain and remainder rules are LIB-BRAND-SALES-01's: SKU grain (latest
-- mws_items row per SKU, by dtUpdatedOn then ID); sales of a SKU with no
-- mws_items row or a blank Brand are unmapped_sales; brand_sales +
-- unmapped_sales + other_label_sales = sku_table_sales in every month.
-- Compare sku_table_sales with account_sales_dpst_date (MPR-04's ops) and
-- quote the gap. brand_ad_spend is SUM(Cost) on campaign.Brand, the column
-- the monthly report's sub-brand ACOS rule reads. A month with no row in any
-- source returns no row.

SELECT
    k.month                                                       AS month,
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
    SELECT DATE_FORMAT(x.DateTime, '%Y-%m') AS month
    FROM business_reports_dpst_sku x
    WHERE x.SellerID = :seller_id
      AND (   (x.DateTime >= :prior_month_start AND x.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
           OR (x.DateTime >= :prior_year_month  AND x.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
    UNION
    SELECT DATE_FORMAT(y.DateTime, '%Y-%m') AS month
    FROM business_reports_dpst_date y
    WHERE y.SellerID = :seller_id
      AND (   (y.DateTime >= :prior_month_start AND y.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
           OR (y.DateTime >= :prior_year_month  AND y.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
    UNION
    SELECT DATE_FORMAT(cm.DateTime, '%Y-%m') AS month
    FROM campaignmetric cm
    JOIN campaign cc ON cm.CampaignID = cc.ID
    WHERE cm.SellerID = :seller_id
      AND cc.Brand = :ads_brand_label
      AND (   (cm.DateTime >= :prior_month_start AND cm.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
           OR (cm.DateTime >= :prior_year_month  AND cm.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
) k
LEFT JOIN (
    SELECT
        s.month,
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
            DATE_FORMAT(r.DateTime, '%Y-%m') AS month,
            SUM(r.Amount)                    AS Amount,
            SUM(r.UnitsOrdered)              AS UnitsOrdered
        FROM business_reports_dpst_sku r
        WHERE r.SellerID = :seller_id
          AND (   (r.DateTime >= :prior_month_start AND r.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
               OR (r.DateTime >= :prior_year_month  AND r.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
        GROUP BY r.SellerID, r.Sku, DATE_FORMAT(r.DateTime, '%Y-%m')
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
              AND (   (q.DateTime >= :prior_month_start AND q.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
                   OR (q.DateTime >= :prior_year_month  AND q.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
        ) u
    ) lb ON lb.SellerID = s.SellerID AND lb.Sku = s.Sku
    LEFT JOIN mws_items mi ON mi.ID = lb.item_id
    GROUP BY s.month
) sk ON sk.month = k.month
LEFT JOIN (
    SELECT DATE_FORMAT(d.DateTime, '%Y-%m') AS month, SUM(d.SalesAmount) AS account_sales
    FROM business_reports_dpst_date d
    WHERE d.SellerID = :seller_id
      AND (   (d.DateTime >= :prior_month_start AND d.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
           OR (d.DateTime >= :prior_year_month  AND d.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
    GROUP BY DATE_FORMAT(d.DateTime, '%Y-%m')
) dt ON dt.month = k.month
LEFT JOIN (
    SELECT DATE_FORMAT(c.DateTime, '%Y-%m') AS month, SUM(c.Cost) AS brand_ad_spend, SUM(c.Sales) AS brand_ad_sales
    FROM campaignmetric c
    JOIN campaign cp ON c.CampaignID = cp.ID
    WHERE c.SellerID = :seller_id
      AND cp.Brand = :ads_brand_label
      AND (   (c.DateTime >= :prior_month_start AND c.DateTime < DATE_ADD(:current_month_end, INTERVAL 1 DAY))
           OR (c.DateTime >= :prior_year_month  AND c.DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
    GROUP BY DATE_FORMAT(c.DateTime, '%Y-%m')
) sp ON sp.month = k.month
ORDER BY k.month;
