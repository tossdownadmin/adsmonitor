---
name: Tracking health
description: Diagnoses broken or degraded conversion tracking — pixel not firing, conversion events dropping while traffic holds, Meta recording fewer of the real orders.
rules: [pixel_stale, pixel_event_drop, conversion_rate_drop, orders_gap, crm_feed_stale]
platform: meta
---
Tracking problems are the most expensive kind of alert: Meta optimises towards the events it receives, so when purchases stop arriving the delivery system starts buying the wrong people, and every CPA and ROAS number in the account becomes wrong. Treat these as urgent even when spend looks normal.

Read the signals together:
- **Pixel not firing at all** (no events in 24h+): the base pixel was removed or the site is down. Every account using this pixel is affected.
- **Conversion event dropped, page views held:** the site still loads the pixel but the purchase/lead step no longer sends its event. Typical causes for restaurant ordering sites: checkout or ordering platform changed (new theme, new online-ordering provider, thank-you page moved to another domain), a tag manager change, consent banner blocking after an update, Conversions API token expired.
- **CRM lead statuses stopped:** "conversion leads" ad sets learn from the statuses the CRM sends back (Qualified, Converted, Bad). When the feed goes quiet Meta optimises blind and lead quality and volume usually slide a few days later. The form leads themselves are still counted; the fix is the CRM sync or upload, not the ads.
- **Conversion rate from ads collapsed, clicks held:** (website results only) either tracking broke or the ordering flow itself broke (store closed online, delivery zone changed, menu item in the ad unavailable). Say both are possible and which one the other signals favour.
- **Meta vs real orders gap:** real orders held but Meta records far fewer of them. This is the strongest proof of a tracking break; demand did not fall.

Events Manager is already checked for you: `events_manager_live` gives, per pixel or dataset, when any event and each event (Purchase, Lead, PageView...) was last received, the last-24h count and the daily average. Quote those times ("last Purchase 3 days ago, PageView 1 h ago") instead of asking anyone to open Events Manager, use Pixel Helper or send test events.

Recommended actions usually include:
1. If PageView is recent but the conversion event is days old: the purchase/lead step lost its tag — check the thank-you/confirmation page and the ordering platform's pixel settings.
2. If nothing at all is recent: the base pixel or site is down — check the site loads the pixel code / tag manager container.
3. If Conversions API is used, check the integration (partner app or server) is still connected and its token valid.
4. Ask the client or web team what changed on the site or ordering platform since the last event was received.
5. Until fixed: do not judge campaigns by Meta results, and avoid cutting budgets based on the drop — the ads may be fine.
