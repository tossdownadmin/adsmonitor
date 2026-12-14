import { q } from './db';
import * as meta from './meta';

/** Lines that send someone to check by hand what the app already checked (Events Manager, test events...). */
export const MANUAL_CHECK = /events manager|pixel helper|test event|test order|test purchase|place a test|test conversion|diagnostics tab/i;

export const TRACKING_RULES = ['pixel_stale', 'pixel_event_drop', 'conversion_rate_drop', 'orders_gap', 'crm_feed_stale'];

export type LiveEvent = { event: string; last: string | null; last24h: number; perDay7d: number };
export type LiveDataset = { id: string; name: string; lastAny: string | null; events: LiveEvent[]; checkedAt: string; error?: string };

/**
 * What Events Manager shows right now for the pixel(s) / dataset behind a tracking alert: when anything was
 * last received, and per event when it was last received, how many in the last 24 h and per day over 7 days.
 * Fetched live from Meta (the same stats Events Manager uses), so nobody needs to open it to check.
 */
export async function liveTracking(alert: { rule: string; account_id: string; entity_id: string | null }): Promise<LiveDataset[]> {
  let ids: string[] = [];
  if ((alert.rule === 'pixel_stale' || alert.rule === 'crm_feed_stale') && alert.entity_id) ids = [String(alert.entity_id)];
  else {
    // The pixels live ad sets optimise on and that spent in the last 3 days (same rule as the alerts).
    const rows = await q(
      `SELECT p.pixel_id FROM pixels p WHERE p.account_id=$1 AND p.used_by_ads AND NOT p.is_unavailable AND EXISTS (
         SELECT 1 FROM ad_daily x WHERE x.account_id=p.account_id AND x.adset_id = ANY(p.adset_ids)
           AND x.date > (SELECT MAX(date) FROM ad_daily WHERE account_id=$1) - 3 AND x.spend > 0)`, [alert.account_id]);
    ids = rows.map((r) => String(r.pixel_id));
  }
  const out: LiveDataset[] = [];
  for (const id of ids.slice(0, 3)) {
    const checkedAt = new Date().toISOString();
    try {
      const [info, act] = await Promise.all([meta.datasetInfo(id), meta.pixelActivity(id, 7)]);
      const totals: Record<string, number> = {};
      for (const day of Object.values(act.daily)) for (const [e, c] of Object.entries(day)) totals[e] = (totals[e] || 0) + c;
      const events = Object.keys({ ...totals, ...act.last }).map((e) => ({
        event: e, last: act.last[e] ?? null, last24h: act.last24[e] || 0, perDay7d: Math.round(((totals[e] || 0) / 7) * 10) / 10,
      })).sort((x, y) => String(y.last || '').localeCompare(String(x.last || '')));
      out.push({ id, name: info.name, lastAny: info.last_fired_time, events, checkedAt });
    } catch (e: any) {
      // Meta unreachable: fall back to what the last sync stored.
      const [p] = await q(`SELECT name, last_fired_time, last_events FROM pixels WHERE account_id=$1 AND pixel_id=$2`, [alert.account_id, id]);
      out.push({ id, name: p?.name || id, lastAny: p?.last_fired_time ?? null, checkedAt: checkedAt, error: e.message,
        events: Object.entries(p?.last_events || {}).map(([event, last]) => ({ event, last: String(last), last24h: 0, perDay7d: 0 })) });
    }
  }
  return out;
}
