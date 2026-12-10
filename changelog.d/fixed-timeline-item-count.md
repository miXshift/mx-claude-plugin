- **`mixshift timeline list` now shows how many items a committed Ads change touched.**
  The summary line for a commit used to count the campaign, ad group and keyword ids
  found in the request and label that number as the item count, so 70 keywords added
  across 9 ad groups read as `keywords×18`. It now shows the number of items in the
  change set (`keywords×70`). Older entries recorded before the item count was stored
  show their id count as `refs×N` instead, so it is not mistaken for an item count.
  Nothing stored on the timeline is changed.
