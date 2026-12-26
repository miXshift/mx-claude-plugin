- **When Amazon refuses a change, the CLI now says which item and why.** A commit Amazon
  refused in full used to print only "0 of 2 items applied; 2 refused" and was recorded as an
  unknown error. It now lists each refused item (its position, or its SKU for a listing change, or
  each problem on an FBA inbound step) with the code and reason Amazon gave, in text and in
  `--json`, and exits with a failure, so you can fix the item and send it again. A partly applied
  Ads commit lists the items Amazon refused too, and warnings on a preview (such as a DSP line item
  that still needs a location target) are shown in both output modes.
