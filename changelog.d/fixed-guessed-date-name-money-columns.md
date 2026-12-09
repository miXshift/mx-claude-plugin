- **A wrong column name on four more tables now comes with the right one.** When a data
  query names a date, name or money column that does not exist on `campaignmetric`,
  `keywordtargetingmetric`, `mws_inventory_health` or `asinmetric` (for example
  `ReportDate`, `SnapshotDate`, `TargetingText` or `DailyBudget`), the check that stops it
  before it is sent now says which real column to use, and the table's description names
  its date, name and money columns.
