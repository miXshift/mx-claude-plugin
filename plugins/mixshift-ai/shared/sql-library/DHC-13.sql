-- ID: DHC-13
-- Purpose: Completeness gate for the daily health check (mx-ops#54). Per
--          CampaignType: the latest loaded day (MAX DateTime), the distinct
--          campaigns reported on each of the last three days (T-3, T-2, T-1),
--          and a trailing 14-day baseline (T-17 through T-4) of distinct
--          campaigns per day. short_t1 / short_t2 / short_t3 = 1 when that
--          day reported fewer campaigns than every baseline day AND fewer
--          than 90% of the baseline average, which is how an ingest gap at
--          the trailing edge shows (it grows over several days, it does not
--          drop to zero at once).
-- Params: :seller_id, :yesterday
-- Consumers: daily-health-check (Step 1 completeness gate)
-- Tier: 1
-- Note: Missing campaignmetric rows read as $0.00 in DHC-01 and DHC-06, and
--       DHC-10 cannot see them (its campaign and keyword sides read the same
--       ingest). This query is the only check that a day is fully loaded.
--       A CampaignType is gated only when it has rows on all 14 baseline days
--       (baseline_days = 14); a type that is new or runs on some days only is
--       reported but never marked short. The baseline stops at T-4 so that
--       the short days themselves do not pull it down.

SELECT
    d.CampaignType,
    MAX(d.DateTime)                                                   AS max_date,
    SUM(CASE WHEN d.DateTime = :yesterday
             THEN d.campaigns ELSE 0 END)                             AS campaigns_t1,
    SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 1 DAY)
             THEN d.campaigns ELSE 0 END)                             AS campaigns_t2,
    SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 2 DAY)
             THEN d.campaigns ELSE 0 END)                             AS campaigns_t3,
    SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY)
             THEN 1 ELSE 0 END)                                       AS baseline_days,
    ROUND(SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY)
                   THEN d.campaigns ELSE 0 END) / 14, 1)              AS baseline_avg,
    MIN(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY)
             THEN d.campaigns END)                                    AS baseline_min,
    CASE WHEN SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN 1 ELSE 0 END) = 14
          AND SUM(CASE WHEN d.DateTime = :yesterday THEN d.campaigns ELSE 0 END)
              < MIN(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns END)
          AND SUM(CASE WHEN d.DateTime = :yesterday THEN d.campaigns ELSE 0 END)
              < 0.9 * SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns ELSE 0 END) / 14
         THEN 1 ELSE 0 END                                            AS short_t1,
    CASE WHEN SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN 1 ELSE 0 END) = 14
          AND SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 1 DAY) THEN d.campaigns ELSE 0 END)
              < MIN(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns END)
          AND SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 1 DAY) THEN d.campaigns ELSE 0 END)
              < 0.9 * SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns ELSE 0 END) / 14
         THEN 1 ELSE 0 END                                            AS short_t2,
    CASE WHEN SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN 1 ELSE 0 END) = 14
          AND SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 2 DAY) THEN d.campaigns ELSE 0 END)
              < MIN(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns END)
          AND SUM(CASE WHEN d.DateTime = DATE_SUB(:yesterday, INTERVAL 2 DAY) THEN d.campaigns ELSE 0 END)
              < 0.9 * SUM(CASE WHEN d.DateTime <= DATE_SUB(:yesterday, INTERVAL 3 DAY) THEN d.campaigns ELSE 0 END) / 14
         THEN 1 ELSE 0 END                                            AS short_t3
FROM (
    SELECT CampaignType,
           DateTime,
           COUNT(DISTINCT CampaignID) AS campaigns
    FROM campaignmetric
    WHERE SellerID = :seller_id
      AND DateTime >= DATE_SUB(:yesterday, INTERVAL 16 DAY)
      AND DateTime <= :yesterday
    GROUP BY CampaignType, DateTime
) d
GROUP BY d.CampaignType
ORDER BY short_t1 DESC, baseline_avg DESC;
