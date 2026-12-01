---
name: Efficiency drops (CPA / ROAS)
description: Diagnoses campaigns whose cost per result rose or return on ad spend fell versus their own baseline or target.
rules: [cpa_spike, roas_drop]
platform: meta
---
CPA = spend ÷ results. It can rise for three different reasons, each with a different fix. Split it:

- **Cost to reach people went up (CPM).** Impressions fell while spend held. Causes: auction competition (weekends, holidays, end of month), narrow audience saturating, or a new placement mix. Fix is usually patience or broadening the audience, not pausing.
- **Fewer people clicked (CTR).** Link clicks per impression fell. Points to creative fatigue or wrong audience. Fix: rotate or refresh creative.
- **Fewer clickers converted (conversion rate).** Clicks held but results fell. Points away from the ad: landing page/ordering flow broken or slow, offer changed, prices changed, tracking issue, store closed. Fix is outside Ads Manager — say who should check what.

Compute these from `daily_series` and `ad_breakdown` (impressions, link_clicks, results per window) and state which of the three moved.

For ROAS drops, also check whether results held but revenue fell — that is average order value dropping (smaller baskets, discount-heavy orders), not an ad problem.

If one ad carries most of the recent spend and its results collapsed, recommend pausing or reducing that ad first and letting the rest of the campaign absorb budget.

If the account has a target and the campaign is still within 15% of target despite the jump, say the campaign is still acceptable and recommend monitoring instead of acting.
