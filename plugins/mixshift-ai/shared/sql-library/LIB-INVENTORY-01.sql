-- ID: LIB-INVENTORY-01
-- Purpose: Daily Seller Central FBA stock per ASIN for ONE seller over a
--          date range, from mws_inventory_history, with each FNSKU pool's
--          units counted once per day: fulfillable (sellable), inbound
--          working / shipped / receiving, reserved and unfulfillable.
-- Params: :seller_id, :start_date, :end_date, :asin
--         (:asin is a single ASIN, or NULL for every ASIN of the seller;
--          the dates are inclusive days, 'YYYY-MM-DD')
-- Consumers: mx-max-report (hand-written Seller Central stock reads),
--            mx-data-explore (ad-hoc stock by ASIN)
-- Tier: 1
--
-- Grain of mws_inventory_history: one row per SKU per day. Several SKUs can
-- share one FNSKU pool (commingled or stickerless: an FBA SKU, a stickerless
-- SKU and a merchant-fulfilled SKU on the same ASIN), and the feed states
-- the pool's full quantities on EVERY SKU row of the pool. So a SUM of
-- FulfillableQuantity (or any quantity column) across rows counts the same
-- units once per SKU in the pool, two to three times the real stock for a
-- pooled ASIN. The inner level takes one value per pool per day: MAX per
-- (SellerID, day, ASIN, FNSKU, InventoryCondition). The outer level adds
-- the pools up per day and ASIN. Merchant-fulfilled rows
-- (FulfillmentChannel 'DEFAULT', also 'Merchant', 'MFN', 'FBM') are not FBA
-- stock and are left out; a row with no channel (NULL, seen on old SKUs) is
-- kept as FBA, as in the report battery. pools and sku_rows show where a pool repeat was
-- collapsed (sku_rows > pools). A zero-stock test is unaffected by the
-- repeat (a row sum is 0 exactly when every pool is 0); every count and
-- total is not.
-- Within a pool the quantities were identical on every row when measured
-- (no Country or InventoryLocation split). If an account shows different
-- values inside one pool, check those two columns before relying on MAX.
--
-- Account total for one day (month-end sellable): run this query with
-- :start_date = :end_date = that day and :asin = NULL, then add up the
-- fulfillable column (each row is already one value per pool). As one
-- statement:
--   SELECT SUM(p.fulfillable) AS fulfillable, COUNT(*) AS pools
--   FROM (
--       SELECT MAX(h.FulfillableQuantity) AS fulfillable
--       FROM mws_inventory_history h
--       WHERE h.SellerID = :seller_id
--         AND h.DateTime = :end_date
--         AND (h.FulfillmentChannel IS NULL
--              OR h.FulfillmentChannel NOT IN ('DEFAULT', 'Merchant', 'MFN', 'FBM'))
--       GROUP BY h.ASIN, h.FNSKU, h.InventoryCondition
--   ) p;
-- A day the feed did not load gives no rows here and a NULL total with 0
-- pools above, which is not zero stock: check MAX(DateTime) for the seller
-- before quoting a month-end figure, and say which day it is.
-- No LIMIT: one row per day and ASIN that had FBA rows. Narrow with :asin
-- or a shorter range for a large catalog.

SELECT
    p.snapshot_date                        AS snapshot_date,
    p.ASIN                                 AS asin,
    MAX(p.ItemName)                        AS item_name,
    SUM(p.FulfillableQuantity)             AS fulfillable,
    SUM(p.InboundWorkingQuantity)          AS inbound_working,
    SUM(p.InboundShippedQuantity)          AS inbound_shipped,
    SUM(p.InboundReceivingQuantity)        AS inbound_receiving,
    SUM(p.TotalReservedQuantity)           AS reserved,
    SUM(p.TotalUnfulfillableQuantity)      AS unfulfillable,
    COUNT(*)                               AS pools,
    SUM(p.sku_rows)                        AS sku_rows
FROM (
    SELECT
        h.SellerID,
        DATE(h.DateTime)                   AS snapshot_date,
        h.ASIN,
        h.FNSKU,
        h.InventoryCondition,
        MAX(h.ItemName)                    AS ItemName,
        MAX(h.FulfillableQuantity)         AS FulfillableQuantity,
        MAX(h.InboundWorkingQuantity)      AS InboundWorkingQuantity,
        MAX(h.InboundShippedQuantity)      AS InboundShippedQuantity,
        MAX(h.InboundReceivingQuantity)    AS InboundReceivingQuantity,
        MAX(h.TotalReservedQuantity)       AS TotalReservedQuantity,
        MAX(h.TotalUnfulfillableQuantity)  AS TotalUnfulfillableQuantity,
        COUNT(*)                           AS sku_rows
    FROM mws_inventory_history h
    WHERE h.SellerID = :seller_id
      AND h.DateTime BETWEEN :start_date AND :end_date
      AND (:asin IS NULL OR h.ASIN = :asin)
      AND (h.FulfillmentChannel IS NULL
           OR h.FulfillmentChannel NOT IN ('DEFAULT', 'Merchant', 'MFN', 'FBM'))
    GROUP BY h.SellerID, DATE(h.DateTime), h.ASIN, h.FNSKU, h.InventoryCondition
) p
GROUP BY p.snapshot_date, p.ASIN
ORDER BY snapshot_date, asin;
