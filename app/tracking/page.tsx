import { q, ensureSchema } from '@/lib/db';
import { ago, fmtNum } from '@/lib/format';
import { pixelEventFor } from '@/lib/meta';
import { MAIN_RESULT } from '@/lib/accounts';

export const dynamic = 'force-dynamic';

import { TRACKING_RULES } from '@/lib/events-manager';

export default async function Tracking() {
  await ensureSchema();
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const accounts = maxd
    ? await q(
        `SELECT a.id, a.name, a.primary_action, a.primary_action_auto, a.account_status,
           SUM(d.spend) FILTER (WHERE d.date > $1::date - 3) spend3,
           SUM(d.results) FILTER (WHERE d.date > $1::date - 3 AND ${MAIN_RESULT}) res3,
           SUM(d.link_clicks) FILTER (WHERE d.date > $1::date - 3 AND ${MAIN_RESULT}) clicks3,
           SUM(d.results) FILTER (WHERE d.date <= $1::date - 3 AND ${MAIN_RESULT}) res7,
           SUM(d.link_clicks) FILTER (WHERE d.date <= $1::date - 3 AND ${MAIN_RESULT}) clicks7
         FROM accounts a JOIN ad_daily d ON d.account_id=a.id AND d.date > $1::date - 10
         WHERE a.enabled
         GROUP BY a.id HAVING SUM(d.spend) FILTER (WHERE d.date > $1::date - 7) > 0 ORDER BY a.name`,
        [maxd],
      )
    : [];
  const ids = accounts.map((a) => a.id);
  const [pixels, events, alerts] = await Promise.all([
    // active = a live ad set optimises on it and spent in the last 3 days (same rule as the alerts)
    q(`SELECT p.*, (p.used_by_ads AND NOT p.is_unavailable AND EXISTS (
         SELECT 1 FROM ad_daily x WHERE x.account_id=p.account_id AND x.adset_id = ANY(p.adset_ids) AND x.date > $2::date - 3 AND x.spend > 0)) active
       FROM pixels p WHERE p.account_id = ANY($1::text[])`, [ids, maxd || '1970-01-01']),
    maxd ? q(`SELECT account_id, event, SUM(count) FILTER (WHERE date > $2::date - 3 AND date <= $2::date) / 3.0 r,
                     SUM(count) FILTER (WHERE date > $2::date - 10 AND date <= $2::date - 3) / 7.0 b
              FROM pixel_events e WHERE account_id = ANY($1::text[])
                AND EXISTS (SELECT 1 FROM pixels p WHERE p.account_id=e.account_id AND p.pixel_id=e.pixel_id AND p.used_by_ads AND NOT p.is_unavailable
                  AND EXISTS (SELECT 1 FROM ad_daily x WHERE x.account_id=p.account_id AND x.adset_id = ANY(p.adset_ids) AND x.date > $2::date - 3 AND x.spend > 0))
              GROUP BY 1, 2`, [ids, maxd]) : Promise.resolve([] as any[]),
    q(`SELECT account_id, id, rule, severity, title FROM alerts WHERE status='open' AND rule = ANY($1::text[])`, [TRACKING_RULES]),
  ]);

  const rows = accounts.map((a) => {
    const allPx = pixels.filter((p) => p.account_id === a.id);
    const px = allPx.filter((p) => p.active);
    const ignored = allPx.length - px.length;
    const ev = pixelEventFor(a.primary_action || a.primary_action_auto);
    const e = events.find((x) => x.account_id === a.id && x.event === ev);
    const pv = events.find((x) => x.account_id === a.id && x.event === 'PageView');
    // An account that can't run shows only that, not its pixel problems.
    const blocked = !!a.account_status && Number(a.account_status) !== 1;
    const al = blocked ? [] : alerts.filter((x) => x.account_id === a.id);
    const freshest = px.map((p) => p.last_fired_time).filter(Boolean).sort().pop();
    const rate = (r: any, c: any) => (Number(c) > 0 ? (Number(r) / Number(c)) * 100 : null);
    const status = blocked ? 'blocked' : al.some((x) => x.severity === 'critical') ? 'broken' : al.length ? 'check' : px.length ? 'ok' : allPx.length ? 'nopixel' : 'unknown';
    return { a, px, ignored, ev, e, pv, al, freshest, cr3: rate(a.res3, a.clicks3), cr7: rate(a.res7, a.clicks7), status };
  });
  const order = { blocked: 5, broken: 0, check: 1, unknown: 2, nopixel: 3, ok: 4 } as Record<string, number>;
  rows.sort((x, y) => order[x.status] - order[y.status]);
  const label: Record<string, [string, string]> = {
    blocked: ['Account can’t run (payment or account problem)', ''], broken: ['Broken', 'crit'], check: ['Check', 'warn'], ok: ['Tracking', 'good'], unknown: ['No pixel access', ''], nopixel: ['Ads use no pixel', ''],
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Tracking health</h1>
          <p className="lede">
            Whether Meta is still receiving each account's conversions. A pixel is only checked when a live ad set optimises on it (website
            conversions, value or landing page views) and spent in the last 3 days; every other pixel is ignored. "Ads use no pixel" means the live
            campaigns optimise for something else, such as profile visits, messages or instant forms.
          </p>
        </div>
      </header>

      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="data">
          <thead>
            <tr>
              <th>Account</th><th>Status</th><th>Pixel last event</th><th className="num">Conversion events / day</th>
              <th className="num">Page views / day</th><th className="num">Ad conversion rate</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ a, px, ignored, ev, e, pv, al, freshest, cr3, cr7, status }) => {
              const [text, cls] = label[status];
              const dp = (x: any) => (Number(x) >= 10 ? 0 : 1);
              const trend = (r: any, b: any) => (b && Number(b) > 0 ? `${fmtNum(r, dp(r))} vs ${fmtNum(b, dp(b))}` : r ? fmtNum(r, dp(r)) : "—");
              return (
                <tr key={a.id}>
                  <td>
                    <a href={`/accounts/${a.id}`} style={{ fontWeight: 600, color: 'var(--ink)' }}>{a.name}</a>
                    {al.map((x) => <div key={x.id} className="small"><a href={`/alerts?id=${x.id}&account=${a.id}`}>{x.title}</a></div>)}
                  </td>
                  <td><span className={`tag ${cls}`}>{text}</span></td>
                  <td className="small">
                    {freshest ? ago(freshest) : px.length ? 'never' : '—'}
                    <div className="muted">{px.map((p) => `${p.name}${p.optimised_event ? ` (${String(p.optimised_event).toLowerCase().replace(/_/g, ' ')})` : ''}`).join(', ')}</div>
                    {ignored ? <div className="muted">{ignored} other pixel{ignored === 1 ? '' : 's'} not used by live ads, ignored</div> : null}
                  </td>
                  <td className="num">{e ? trend(e.r, e.b) : '—'}<div className="small muted">{ev || 'no pixel event for this result'}</div></td>
                  <td className="num">{pv ? trend(pv.r, pv.b) : '—'}</td>
                  <td className="num">{cr3 !== null ? `${cr3.toFixed(1)}%` : '—'}<div className="small muted">{cr7 !== null ? `${cr7.toFixed(1)}% the week before` : ''}</div></td>
                </tr>
              );
            })}
            {!rows.length ? <tr><td colSpan={6} className="empty"><strong>No active accounts yet</strong>Run a sync first.</td></tr> : null}
          </tbody>
        </table>
      </div>

    </>
  );
}
