-- ID: MPR-05
-- Purpose: Full-Funnel and Review Requests coverage. For each of the current,
--          prior, and prior-year months, the first and last day that has rows
--          for these campaign types and their spend, so the monthly report
--          can say when a period has no rows for them, or may be missing its
--          last days.
-- Params: :seller_id, :curr_month, :prior_month, :prior_year_month
-- Consumers: monthly-performance-report (both account types)
-- Tier: 1
--
-- Source: campaignmetric, CampaignType fullFunnel and reviewRequests. These
-- campaigns are loaded one seller account at a time, at campaign level only,
-- with history back to when these ad types first became available for the
-- account (backfilled once; an account added later may start later). An account can have no rows at all, or rows
-- starting partway through a month; a month before its first row has no
-- rows for these types, which is not zero spend. The totals in
-- MPR-01 and MPR-02 already include these rows where they are loaded.
-- The three params are month-start dates (YYYY-MM-01), the same ones MPR-01
-- takes. Each month is a half-open range on DateTime so the column stays
-- free of functions in WHERE. A month with no rows for a campaign type
-- returns no row for it.

SELECT
    CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME) AS DateTime,
    CampaignType,
    DATE(MIN(DateTime)) AS first_day,
    DATE(MAX(DateTime)) AS last_day,
    ROUND(SUM(Cost), 2) AS spend
FROM campaignmetric
WHERE SellerID = :seller_id
  AND CampaignType IN ('fullFunnel', 'reviewRequests')
  AND (   (DateTime >= :curr_month       AND DateTime < DATE_ADD(:curr_month,       INTERVAL 1 MONTH))
       OR (DateTime >= :prior_month      AND DateTime < DATE_ADD(:prior_month,      INTERVAL 1 MONTH))
       OR (DateTime >= :prior_year_month AND DateTime < DATE_ADD(:prior_year_month, INTERVAL 1 MONTH)))
GROUP BY CAST(DATE_FORMAT(DateTime, '%Y-%m-01') AS DATETIME), CampaignType
ORDER BY DateTime DESC, CampaignType;
