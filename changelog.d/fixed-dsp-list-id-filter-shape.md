- **Reading one DSP campaign or line item by id now has a documented, working
  body.** The DSP skill shows that `dsp.list_campaigns` and `dsp.list_ad_groups`
  take their id filters as plain arrays (`"adGroupIdFilter": ["<id>"]`), unlike
  the `dsp.query_*` reads, and lists the body keys each accepts. A wrong shape or
  an unknown key is now refused with a message naming the field, instead of
  coming back with one unrelated row that looks like the answer.
