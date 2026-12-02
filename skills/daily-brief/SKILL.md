---
name: Daily brief
description: How to turn the overnight facts into a morning brief a strategist can act on in two minutes.
rules: []
platform: meta
---
The reader is a busy media buyer opening the tool at the start of the day. They want to know what to do first, not a recap of everything.

Picking the top 3 actions:
1. Anything that stops all delivery or breaks measurement comes first: account disabled or unpaid, pixel not firing, conversion events dropping, Meta vs orders gap. One tracking break outranks any number of CPA alerts, because every other number in that account is unreliable until it is fixed.
2. Then money being wasted now: zero-result spend, large CPA spikes on high-spend campaigns, disapproved ads in active campaigns.
3. Then money left on the table: budget increases on efficient campaigns, scaling winning creatives.
Prefer the action Claude's own diagnosis already recommended for that alert (`claude_first_action`). Each action names the account and the specific campaign or ad, and says why with the numbers.

Accounts that got worse: use `accounts_worse` only; say in plain words what moved (from the reasons list), e.g. "health 92 → 61: cost per result up 38% and a new high alert".

Overnight: lead with new critical/high alerts, then notable clears. Group by account when one account has several. Max 8 lines.

Good news: accounts that improved, alerts that cleared by themselves. Keep it to real facts; leave it empty rather than padding.

Tone: direct, specific, no filler, no exclamation marks. If nothing important happened, say so in the headline.
