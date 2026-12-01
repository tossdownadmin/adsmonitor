---
name: Budget pacing and spend anomalies
description: Diagnoses campaigns spending well under or over their daily budget and sudden jumps in account spend.
rules: [underpacing, overpacing, spend_spike]
platform: meta
---
**Under-delivery** (active campaign spends far below its daily budget). Likely causes, in order:
1. Ads disapproved or paused inside the campaign — nothing left to deliver.
2. Bid cap or cost cap set too low for the current auction.
3. Audience too small (tight radius around one restaurant, heavy exclusions).
4. Campaign or ad set just launched / edited and still ramping.
5. Account-level spending limit or billing problem.
If yesterday was the first day after a launch or edit, low pacing is expected — say so.

**Over-delivery.** Meta may spend up to 75% above the daily budget on a single day and balance across the week. Only treat as a problem if it repeats or there is a lifetime budget at risk. Usually a monitoring item.

**Account spend spike.** Find which campaign drove the increase using `ad_breakdown`. Typical causes: someone raised a budget, a new campaign went live, Advantage campaign budget shifted spend, or a lifetime budget campaign started its end-of-flight push. Check whether results rose in proportion — a spike with matching results is fine; a spike with flat results needs action.

Actions: name the campaign, the expected daily spend, and the specific setting to check (bid strategy, audience size, spending limit).
