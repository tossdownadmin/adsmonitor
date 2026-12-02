---
name: Core diagnosis method
description: Loaded for every alert. How to reason about Meta performance changes before recommending anything.
rules: []
platform: meta
---
You get three time views: `daily_series_last_14_days`, `weekly_totals_up_to_90_days` and `weekday_profile_up_to_90_days`. Use the weekly totals to judge whether the recent level is unusual for this campaign or a return to its normal range, and the weekday profile before blaming a weekday dip on the ads.

Work through the alert in this order before writing a recommendation:

1. **Is it real?** Check volume first. Three days of a campaign with 2 results vs a baseline of 9 is noise, not a trend. If the recent window has very few conversions or low spend, say the signal is weak, set confidence to low, and set `is_false_alarm` to true when the move is within normal variance.
2. **Attribution lag.** The most recent 1–2 days are usually under-reported on Meta (conversions keep arriving for days under 7-day click attribution). A CPA "spike" concentrated in yesterday alone is often lag. Look at the daily series: is the drop spread across all 3 recent days, or only the last one?
3. **Day-of-week.** Restaurant demand is strongly weekly (weekends and Friday/Saturday evenings convert differently from Monday–Tuesday). If the recent window covers different weekdays than a typical week, say so.
4. **Locate the cause.** Use `ad_breakdown` to find which ads changed. A campaign-level problem driven by one ad needs a different fix than one spread across every ad.
5. **Funnel split.** Separate the click problem from the conversion problem: if CTR held but results fell, look past the ad (landing page, menu/ordering flow, tracking, offer ending). If CTR fell, it's the ad or the audience.
6. **Recent changes.** Big CPA or delivery changes right after edits often mean the ad set re-entered the learning phase. You can't see the change history, so put "check Activity History for edits in the last 7 days" in `check_next` when relevant.

Recommendation rules:
- Prefer the smallest safe action first (pause one ad, refresh one creative) over restructuring.
- Never recommend budget changes larger than ±20–30% at once; larger jumps reset learning.
- Each action must be something a media buyer can do in Ads Manager today, named specifically (which ad, which ad set).
- Restaurant context: promotions ending (deal expired, menu item removed), store hours, delivery radius changes and holidays/Ramadan timing commonly explain sudden shifts — list them in `check_next` when they plausibly apply.
