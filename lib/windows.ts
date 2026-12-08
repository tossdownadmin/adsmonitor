import { q } from './db';
import * as meta from './meta';

const num = (x: any) => (x === null || x === undefined || x === '' ? 0 : Number(x) || 0);

/** Store one campaign-level window from Meta (unique reach, frequency, unique engagers, follows). */
export async function storeWindow(accountId: string, win: string, since: string, until: string) {
  const list = await meta.campaignWindow(accountId, since, until);
  await q(`DELETE FROM campaign_window WHERE account_id=$1 AND win=$2`, [accountId, win]);
  for (const r of list) {
    const own = meta.objectiveResult(r);
    await q(
      `INSERT INTO campaign_window (account_id,campaign_id,win,since,until,name,objective,result_type,spend,impressions,reach,frequency,link_clicks,results,revenue,follows,engagements,engagers)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [accountId, r.campaign_id, win, since, until, r.campaign_name ?? null, r.objective ?? null, own?.type ?? null,
        num(r.spend), Math.round(num(r.impressions)), Math.round(num(r.reach)), num(r.frequency), Math.round(num(r.inline_link_clicks)),
        own?.value ?? 0, meta.actionValue(r.action_values, own?.type ?? null), meta.followsFrom(r.actions, r),
        meta.engagementsFrom(r.actions), meta.actionValue(r.unique_actions, 'post_engagement') || null],
    );
  }
}

/**
 * Campaign-level totals for any date range: reuses what the sync stored when the dates match,
 * otherwise asks Meta once and caches it for 6 hours. Returns [] if Meta can't be reached,
 * so callers fall back to ad-level daily sums.
 */
export async function campaignWindowFor(accountId: string, since: string, until: string) {
  const cached = await q(
    `SELECT * FROM campaign_window WHERE account_id=$1 AND since=$2 AND until=$3 AND updated_at > now() - interval '6 hours'`,
    [accountId, since, until]);
  if (cached.length) return cached;
  try {
    await storeWindow(accountId, `r:${since}:${until}`, since, until);
    // Keep the cache small: drop ad-hoc ranges older than a day.
    await q(`DELETE FROM campaign_window WHERE account_id=$1 AND win LIKE 'r:%' AND updated_at < now() - interval '1 day'`, [accountId]);
    return await q(`SELECT * FROM campaign_window WHERE account_id=$1 AND since=$2 AND until=$3`, [accountId, since, until]);
  } catch {
    return [];
  }
}
