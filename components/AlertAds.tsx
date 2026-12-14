import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { campaignMetrics, resultKind } from '@/lib/goals';
import { setupOf, setupLine } from '@/lib/setup';
import { statusLabel } from '@/lib/status';

const COL: Record<string, string> = { campaign: 'campaign_id', adset: 'adset_id', ad: 'ad_id' };

/**
 * The ads behind an alert, last 7 days vs the 7 before: where each sits (campaign › ad set), its
 * ad set's goal, the result and cost for that goal, CTR, and a link to the ad in Ads Manager.
 */
export default async function AlertAds({ a }: { a: any }) {
  const col = COL[a.entity_type];
  if (!col || !a.entity_id) return null;
  const rows = await q(
    `WITH m AS (SELECT MAX(date) d FROM ad_daily WHERE account_id=$1)
     SELECT x.ad_id, MAX(x.ad_name) ad, MAX(x.adset_name) adset, MAX(x.campaign_name) campaign,
            MAX(s.optimization_goal) g, MAX(s.destination_type) dt, MAX(s.promoted_event) ev, MODE() WITHIN GROUP (ORDER BY x.result_type) t,
            MAX(c.thumbnail_url) thumb, COALESCE(MAX(es.effective_status), MAX(c.effective_status)) status, MAX(c.object_type) fmt,
            MAX(es2.effective_status) adset_status, MIN(x.date) FILTER (WHERE spend > 0) first_day,
            SUM(spend) FILTER (WHERE date > m.d - 7) spend, SUM(spend) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) pspend,
            SUM(results) FILTER (WHERE date > m.d - 7) results, SUM(results) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) presults,
            SUM(impressions) FILTER (WHERE date > m.d - 7) impr, SUM(impressions) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) pimpr,
            SUM(link_clicks) FILTER (WHERE date > m.d - 7) lc, SUM(link_clicks) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) plc,
            SUM(clicks) FILTER (WHERE date > m.d - 7) cl, SUM(clicks) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) pcl,
            SUM(revenue) FILTER (WHERE date > m.d - 7) rev, SUM(follows) FILTER (WHERE date > m.d - 7) fol
     FROM ad_daily x CROSS JOIN m
       LEFT JOIN adset_setup s ON s.account_id=x.account_id AND s.adset_id=x.adset_id
       LEFT JOIN ad_creatives c ON c.account_id=x.account_id AND c.ad_id=x.ad_id
       LEFT JOIN entity_status es ON es.account_id=x.account_id AND es.id=x.ad_id
       LEFT JOIN entity_status es2 ON es2.account_id=x.account_id AND es2.id=x.adset_id
     WHERE x.account_id=$1 AND x.${col}=$2 AND x.date > m.d - 90
     GROUP BY x.ad_id HAVING SUM(spend) FILTER (WHERE date > m.d - 14) > 0 ORDER BY SUM(spend) FILTER (WHERE date > m.d - 7) DESC NULLS LAST LIMIT 30`,
    [a.account_id, a.entity_id]);
  if (!rows.length) return null;
  const cur = a.currency || '';
  const act = String(a.account_id).replace(/^act_/, '');
  const n = (v: any) => Number(v || 0);

  return (
    <section className="alert-ads" aria-label="Ads behind this alert">
      <h3>{a.entity_type === 'ad' ? 'This ad' : `Ads in this ${a.entity_type === 'adset' ? 'ad set' : 'campaign'}`} <span className="small muted">last 7 days vs the 7 before</span></h3>
      <ul className="ad-list">
        {rows.map((r) => {
          const setup = setupOf(r.g, r.dt, r.ev);
          const label = setup?.result || resultLabel(r.t);
          const kind = setup?.kind || resultKind(r.t);
          const w = (p: boolean) => ({ spend: n(p ? r.pspend : r.spend), impressions: n(p ? r.pimpr : r.impr), link_clicks: n(p ? r.plc : r.lc), clicks: n(p ? r.pcl : r.cl),
            results: n(p ? r.presults : r.results), revenue: p ? 0 : n(r.rev), follows: p ? 0 : n(r.fol), engagements: 0, reach: null, frequency: null, engagers: null });
          const now = campaignMetrics(kind, w(false), label, { onSite: setup?.onSite });
          const before = n(r.pspend) > 0 ? campaignMetrics(kind, w(true), label, { onSite: setup?.onSite }) : null;
          const ctr = now.extra[0], pctr = before?.extra[0];
          const ctrChg = ctr.value && pctr?.value ? ctr.value / pctr.value - 1 : null;
          const costChg = now.cost.value && before?.cost.value ? now.cost.value / before.cost.value - 1 : null;
          const pct = (d: number | null) => (d === null ? '' : ` (${d > 0 ? '+' : ''}${Math.round(d * 100)}%)`);
          return (
            <li key={r.ad_id}>
              <div className="adcell">
                {r.thumb ? <img src={r.thumb} alt="" loading="lazy" /> : <span className="ph" />}
                <div style={{ minWidth: 0 }}>
                  <span style={{ fontWeight: 500 }}>{r.ad}</span>{' '}
                  <span className={`st ${statusLabel(r.status).tone}`}>{statusLabel(r.status).text}</span>
                  {r.first_day && new Date(r.first_day).getTime() > Date.now() - 7 * 86400000 ? <span className="st new">New</span> : null}
                  <div className="small muted">{r.campaign} › {r.adset}{r.adset_status ? ` (${statusLabel(r.adset_status).text.toLowerCase()})` : ''}</div>
                  <div className="small muted">
                    {setup ? `${setupLine(null, setup)} · ` : ''}

                    <a href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${act}&selected_ad_ids=${r.ad_id}`} target="_blank" rel="noreferrer">Ads Manager</a>
                  </div>
                </div>
              </div>
              <div className="also">
                <span><em>Spend</em> {fmtMoney(n(r.spend), cur)}</span>
                <span><em>{label}</em> {fmtNum(now.result.value ?? 0)}</span>
                <span className={costChg !== null && costChg > 0.15 ? 'warn' : undefined}><em>{now.cost.label}</em> {now.cost.value === null ? '—' : now.cost.per1k ? fmtUnitCost(now.cost.value / 1000, cur, 'reach') : fmtUnitCost(now.cost.value, cur)}{pct(costChg)}</span>
                <span className={ctrChg !== null && ctrChg <= -0.2 ? 'warn' : undefined}><em>{ctr.label}</em> {ctr.value === null ? '—' : `${(ctr.value * 100).toFixed(2)}%`}{pct(ctrChg)}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
