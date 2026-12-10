- **Checking many listings now uses the paged search, not one call per SKU.** The
  retail skill used to leave an assistant free to read each SKU with its own
  listing call, which for a catalog-sized check ran past the request limit and
  failed most calls as rate-limited. It now points a many-SKU check at the paged
  listings search (20 SKUs per call) and says to wait out a rate limit instead of
  resending the same call (mx-ops#603).
