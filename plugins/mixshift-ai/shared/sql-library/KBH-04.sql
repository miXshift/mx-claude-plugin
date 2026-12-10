-- ID: KBH-04
-- Purpose: Coverage denominator for the weekly bid health review. Trailing-30d
--          spend on enabled campaigns, split by targeting surface, so the
--          report can say what share of spend the keyword review covered and
--          what share it did not look at (mx-ops#83).
-- Params: :seller_id, :lookback_days, :run_date
-- Consumers: keyword-bid-health (Round 2 -- coverage line)
-- Tier: 1
-- Note: Same table, window and enabled-campaign join as KBH-01, with no
--       recordType or costType filter, so every targeting row is counted once.
--       in_kbh_scope = 1 is exactly KBH-01's predicate (recordType 'Keyword
--       Targeting' AND costType IN ('cpc', '')), so the in-scope spend here
--       equals the total of KBH-01 spend_t30. Every other surface is spend the
--       review did not look at. Reads keywordtargetingmetric only: never sum it
--       with targetexpressionsmetric (the SP target rows are duplicated there).
--       Campaign types with no target rows (fullFunnel, reviewRequests,
--       sponsoredTelevision) are not in this denominator.

SELECT
    CASE
        WHEN ktm.recordType = 'Keyword Targeting' AND ktm.costType IN ('cpc', '')
             AND ktm.CampaignType = 'sponsoredProducts'           THEN 'sp_keywords'
        WHEN ktm.recordType = 'Keyword Targeting' AND ktm.costType IN ('cpc', '')
             AND ktm.CampaignType = 'headlineSearch'              THEN 'sb_keywords'
        WHEN ktm.recordType = 'Keyword Targeting' AND ktm.costType IN ('cpc', '')
                                                                  THEN 'other_keywords'
        WHEN ktm.recordType = 'Keyword Targeting'                 THEN 'keywords_vcpm'
        WHEN ktm.CampaignType = 'sponsoredProducts'
             AND LOWER(c.TargetingType) = 'auto'                  THEN 'sp_auto_targets'
        WHEN ktm.CampaignType = 'sponsoredProducts'               THEN 'sp_product_targets'
        WHEN ktm.CampaignType = 'headlineSearch'
             AND ktm.KeywordText LIKE 'keyword-group=%'           THEN 'sb_theme_targets'
        WHEN ktm.CampaignType = 'headlineSearch'                  THEN 'sb_product_targets'
        WHEN ktm.CampaignType = 'sponsoredDisplay'                THEN 'sd_targets'
        ELSE 'other_targets'
    END                                                           AS surface,
    MAX(CASE WHEN ktm.recordType = 'Keyword Targeting'
              AND ktm.costType IN ('cpc', '') THEN 1 ELSE 0 END)  AS in_kbh_scope,
    ROUND(SUM(ktm.Cost), 2)                                       AS spend_t30,
    COUNT(DISTINCT ktm.CampaignID)                                AS campaigns
FROM keywordtargetingmetric ktm
JOIN campaign c
  ON c.ID         = ktm.CampaignID
 AND c.SellerID   = ktm.SellerID
WHERE ktm.SellerID = :seller_id
  AND ktm.DateTime >= DATE_SUB(:run_date, INTERVAL :lookback_days DAY)
  AND ktm.DateTime <  :run_date
  AND c.State = 'enabled'
GROUP BY surface
HAVING SUM(ktm.Cost) > 0
ORDER BY in_kbh_scope DESC, spend_t30 DESC;
