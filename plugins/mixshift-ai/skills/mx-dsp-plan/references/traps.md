# Traps we hit, so the next plan doesn't

**BLUF: most of these produce a confident wrong answer, not an error. Check each
one before the plan page goes out.**

| Trap | What happens | Do this instead |
|---|---|---|
| Judging DSP tactics on all delivery | Video, audio and streaming TV looked like failures; most of that spend had served outside the brand's country | Split `dsp_impressions` by `iso_country_code` first; call unproven tactics unproven |
| Claiming targeting that did not exist | A case or a plan says "location targeted" when no location target was set | Read the line item's targets; write only what the account shows |
| Treating attributed return as incremental | Retention-style lines show the best return and the least new-to-brand | Rank by attribution, judge by holdout; around 85% of orders can be "ad-exposed" |
| Uploaded customer list in a wide profile query | Every buyer pool came back blank (suppressed) | Run the list overlap as its own query |
| Duplicate segment names | Several segment ids share a name; indexes in the hundreds | Keep the largest count per pool and name before dividing |
| A trait that only beats your own buyers | "New to fitness" was 2.4x in searchers vs buyers but 0.3x vs the average shopper | Check against the population baseline (or category shoppers at least) before making it a targeting audience; use the rest for messaging |
| Raw population index | Every active pool reads 4x to 5x on everything | Divide by the pool's median index |
| Search pools read as all searchers | AMC only sees search terms where the brand's ad served | Say so on every number from those pools |
| Buyer email deprecated | Warehouse first-order and repeat flags are unreliable from February 2026 | Use Retail Purchases, or Subscribe & Save from `conversions_all` |
| Per-line holdouts | Automated or unexcludable lines reach every other line's held-back shoppers | One holdout audience, excluded everywhere; Performance+ sits out or the read is labeled diluted |
| Rolling holdout membership | Shoppers flip between groups as they act | Build the holdout once, the day before the period; first-time-buyer lines hold out on their first-order day |
| Audience preview as validation | The preview never runs the SQL; mistakes surface hours later as FAILED | Compile-check each query as a reporting dry run on the measurement tables |
| Small audiences | Under 2,000 shoppers fails after the run (store visitors alone: about 1,000 a month for a mid-size brand) | Size first; fold small groups into a broader audience |
| Date arithmetic in audiences | `INTERVAL`, `DATE_SUB`, `DATEDIFF` fail validation | Put the lookback in the window; cut with `SECONDS_BETWEEN` |
| Lookalike seed windows | Over 90 days is refused | Cut the seed to 90 days and tell the user what that changes |
| Run-once audiences | Amazon deactivates them after 30 days | One holdout per month for a quarter-long plan |
| Population baseline results | The run takes hours and its download expires 24 hours after it finishes | Fetch as soon as it succeeds; save the CSV |
| Timeline limit | A plan stake over 4,000 characters never reaches the timeline | Keep the interpretation short; put detail in corpus files |
| Store pages judged on same-visit sales | Story pages hold attention longer but convert less within two weeks | Judge on 30-day new-to-brand buyers plus what retargeting recovers; split-test against the product page |
| Streaming TV audiences | Prime Video viewing looked identical across pools | Treat it as reach among known shoppers, not a persona signal |
