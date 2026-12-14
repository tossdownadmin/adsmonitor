---
name: Spend with zero results
description: Diagnoses campaigns that kept spending for 7 days with no conversions after previously converting.
rules: [zero_results]
platform: meta
---
A campaign that used to convert and then records exactly zero results across three days is far more often a **measurement or website break** than a sudden collapse in demand. Treat it as urgent.

Check the evidence in this order:
1. **Clicks still flowing?** If link clicks in the recent window look normal, people are reaching the site and not converting — or are converting and the conversion is not being recorded. Rank tracking failure first.
2. **Did every campaign in the account go to zero at once?** That points to the Pixel / Conversions API or the website, not this campaign. (`events_manager_live`, when present, shows when the pixel last received each event: a conversion event that stopped arriving settles it.)
3. **Was results count already small?** If the baseline was only a handful of conversions, zero in 7 days can still be normal variance — lower confidence.

Recommended actions usually include:
- If `events_manager_live` shows the conversion event stopped arriving: fix the site / tag / CAPI (say when it was last received).
- Check the landing page / ordering link loads on mobile and the store is accepting orders.
- Only if tracking and site are confirmed fine: reduce budget on the campaign by ~50% until conversions resume, rather than pausing outright (pausing loses learning).
