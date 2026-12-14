import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { campaignMetrics, resultKind } from '@/lib/goals';
import { setupOf, setupLine } from '@/lib/setup';
import { statusLabel } from '@/lib/status';

const COL: Record<string, string> = { campaign: 'campaign_id', adset: 'adset_id', ad: 'ad_id' };
const n = (v: any) => Number(v || 0);

type Win = { spend: number; results: number; impr: number; lc: number; cl: number; rev: number; fol: number };
const zero = (): Win => ({ spend: 0, results: 0, impr: 0, lc: 0, cl: 0, rev: 0, fol: 0 });
const add = (t: Win, w: Win) => { for (const k of Object.keys(t) as (keyof Win)[]) t[k] += w[k]; };

/**
 * The ad sets and ads behind an alert, last 7 days vs the 7 before. Opens with what is causing it: the
 * ad set and the ad that cost the most extra versus last week's rate (or lost the most revenue versus
 * last week's ROAS), with their share of the problem. ROAS shows at every level where revenue is tracked.
 */
export default async function AlertAds({ a }: { a: any }) {
  const col = COL[a.entity_type];
  if (!col || !a.entity_id) return null;
  const rows = await q(
    `WITH m AS (SELECT MAX(date) d FROM ad_daily WHERE account_id=$1)
     SELECT x.ad_id, MAX(x.ad_name) ad, x.adset_id, MAX(x.adset_name) adset, MAX(x.campaign_name) campaign,
            MAX(s.optimization_goal) g, MAX(s.destination_type) dt, MAX(s.promoted_event) ev, MODE() WITHIN GROUP (ORDER BY x.result_type) t,
            MAX(c.thumbnail_url) thumb, COALESCE(MAX(es.effective_status), MAX(c.effective_status)) status,
            MAX(es2.effective_status) adset_status, MIN(x.date) FILTER (WHERE spend > 0) first_day,
            ${['spend', 'results', 'impressions', 'link_clicks', 'clicks', 'revenue', 'follows'].map((k) =>
              `SUM(${k}) FILTER (WHERE date > m.d - 7) r_${k}, SUM(${k}) FILTER (WHERE date <= m.d - 7 AND date > m.d - 14) b_${k}`).join(', ')}
     FROM ad_daily x CROSS JOIN m
       LEFT JOIN adset_setup s ON s.account_id=x.account_id AND s.adset_id=x.adset_id
       LEFT JOIN ad_creatives c ON c.account_id=x.account_id AND c.ad_id=x.ad_id
       LEFT JOIN entity_status es ON es.account_id=x.account_id AND es.id=x.ad_id
       LEFT JOIN entity_status es2 ON es2.account_id=x.account_id AND es2.id=x.adset_id
     WHERE x.account_id=$1 AND x.${col}=$2 AND x.date > m.d - 90
     GROUP BY x.ad_id, x.adset_id HAVING SUM(spend) FILTER (WHERE date > m.d - 14) > 0`,
    [a.account_id, a.entity_id]);
  if (!rows.length) return null;

  const cur = a.currency || '';
  const act = String(a.account_id).replace(/^act_/, '');
  const weekAgo = Date.now() - 7 * 86400000;
  const win = (r: any, p: 'r' | 'b'): Win => ({ spend: n(r[`${p}_spend`]), results: n(r[`${p}_results`]), impr: n(r[`${p}_impressions`]),
    lc: n(r[`${p}_link_clicks`]), cl: n(r[`${p}_clicks`]), rev: n(r[`${p}_revenue`]), fol: n(r[`${p}_follows`]) });

  type Ad = { id: string; name: string; thumb: string | null; status: string | null; isNew: boolean; r: Win; b: Win };
  type Set = { id: string; name: string; status: string | null; setup: ReturnType<typeof setupOf>; type: string | null; isNew: boolean; r: Win; b: Win; ads: Ad[] };
  const sets = new Map<string, Set>();
  for (const r of rows) {
    const id = String(r.adset_id);
    if (!sets.has(id)) sets.set(id, { id, name: r.adset || 'Ad set', status: r.adset_status, setup: setupOf(r.g, r.dt, r.ev), type: r.t, isNew: false, r: zero(), b: zero(), ads: [] });
    const st = sets.get(id)!;
    const ad: Ad = { id: String(r.ad_id), name: r.ad, thumb: r.thumb, status: r.status, isNew: !!r.first_day && new Date(r.first_day).getTime() > weekAgo, r: win(r, 'r'), b: win(r, 'b') };
    st.ads.push(ad); add(st.r, ad.r); add(st.b, ad.b);
  }
  for (const st of sets.values()) st.isNew = st.b.spend === 0 && st.r.spend > 0;
  const all = { r: zero(), b: zero() };
  for (const st of sets.values()) { add(all.r, st.r); add(all.b, st.b); }

  const roasAlert = a.rule === 'roas_drop';
  // Only ad sets chasing the result this alert is about are measured (a landing-page-view ad set is never
  // judged on cost per purchase). The others are listed separately, untouched.
  const title = String(a.title || '').toLowerCase();
  const labelOf = (st: Set) => (st.setup?.result || resultLabel(st.type)).toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
  const inScope = (st: Set) => roasAlert || title.includes(labelOf(st));
  const scoped = [...sets.values()].filter(inScope);
  const useSets = scoped.length ? scoped : [...sets.values()];
  const others = [...sets.values()].filter((st) => !useSets.includes(st));
  const sc = { r: zero(), b: zero() };
  for (const st of useSets) { add(sc.r, st.r); add(sc.b, st.b); }
  // What "normal" was last week: the alert's own baseline when it has one.
  const refCost: number | null = n(a.metrics?.baseline_cpa) || (sc.b.results > 0 ? sc.b.spend / sc.b.results : null);
  const refRoas: number | null = n(a.metrics?.baseline_roas) || (sc.b.spend > 0 && sc.b.rev > 0 ? sc.b.rev / sc.b.spend : null);
  const hasRevenue = all.r.rev + all.b.rev > 0;
  // Extra cost vs last week's rate (or revenue missing vs last week's ROAS). Positive = part of the problem.
  const excess = (w: Win) => roasAlert
    ? (refRoas !== null ? w.spend * refRoas - w.rev : 0)
    : (refCost !== null ? w.spend - w.results * refCost : 0);

  const list = useSets.map((st) => ({ ...st, x: excess(st.r), ads: st.ads.map((d) => ({ ...d, x: excess(d.r) })).sort((p, q2) => q2.r.spend - p.r.spend) }))
    .sort((p, q2) => q2.x - p.x || q2.r.spend - p.r.spend);
  const totalX = list.reduce((t, st) => t + Math.max(0, st.x), 0);
  const mainSet = totalX > 0 && list[0].x > 0 ? list[0] : null;
  const setShare = mainSet ? mainSet.x / totalX : 0;
  const clearSet = !!mainSet && (list.length === 1 || setShare >= 0.4);
  const adsInMain = mainSet ? [...mainSet.ads].sort((p, q2) => q2.x - p.x) : [];
  const setX = Math.max(1e-9, adsInMain.reduce((t, d) => t + Math.max(0, d.x), 0));
  const mainAd = adsInMain[0] && adsInMain[0].x > 0 ? adsInMain[0] : null;
  const adShare = mainAd ? mainAd.x / setX : 0;
  const pctTxt = (x: number) => `${Math.round(x * 100)}%`;

  const measure = (st: Set, w: Win, b: Win) => {
    const label = st.setup?.result || resultLabel(st.type);
    const kind = st.setup?.kind || resultKind(st.type);
    const T = (v: Win) => ({ spend: v.spend, impressions: v.impr, link_clicks: v.lc, clicks: v.cl, results: v.results, revenue: v.rev, follows: v.fol, engagements: 0, reach: null, frequency: null, engagers: null });
    return { label, now: campaignMetrics(kind, T(w), label, { onSite: st.setup?.onSite }), before: b.spend > 0 ? campaignMetrics(kind, T(b), label, { onSite: st.setup?.onSite }) : null };
  };
  const costTxt = (m: any) => (m.value === null ? '—' : m.per1k ? fmtUnitCost(m.value / 1000, cur, 'reach') : fmtUnitCost(m.value, cur));
  const chg = (now: number | null | undefined, prev: number | null | undefined) => (now && prev ? now / prev - 1 : null);
  const chgTxt = (d: number | null) => (d === null || Math.abs(d) < 0.05 ? '' : ` (${d > 0 ? '+' : ''}${Math.round(d * 100)}%)`);
  const roasOf = (w: Win) => (w.spend > 0 ? w.rev / w.spend : null);

  const Chips = ({ st, w, b }: { st: Set; w: Win; b: Win }) => {
    const m = measure(st, w, b);
    const ctr = m.now.extra[0], pctr = m.before?.extra[0];
    const cc = chg(m.now.cost.value, m.before?.cost.value), ctc = chg(ctr.value, pctr?.value);
    const rs = roasOf(w), prs = b.spend > 0 ? roasOf(b) : null, rc = chg(rs, prs);
    return (
      <div className="also">
        <span><em>Spend</em> {fmtMoney(w.spend, cur)}{chgTxt(chg(w.spend, b.spend))}</span>
        <span><em>{m.label}</em> {fmtNum(m.now.result.value ?? 0)}</span>
        <span className={cc !== null && cc > 0.15 ? 'warn' : undefined}><em>{m.now.cost.label}</em> {costTxt(m.now.cost)}{chgTxt(cc)}</span>
        {hasRevenue ? <span className={(rc !== null && rc < -0.15) || (refRoas && rs !== null && rs < refRoas * 0.7) ? 'warn' : undefined}><em>ROAS</em> {rs === null ? '—' : rs.toFixed(2)}{chgTxt(rc)}</span> : null}
        {hasRevenue ? <span><em>Revenue</em> {fmtMoney(w.rev, cur)}</span> : null}
        <span className={ctc !== null && ctc <= -0.2 ? 'warn' : undefined}><em>{ctr.label}</em> {ctr.value === null ? '—' : `${(ctr.value * 100).toFixed(2)}%`}{chgTxt(ctc)}</span>
      </div>
    );
  };
  const Status = ({ s, isNew }: { s: string | null; isNew: boolean }) => (
    <>{' '}<span className={`st ${statusLabel(s).tone}`}>{statusLabel(s).text}</span>{isNew ? <span className="st new">New</span> : null}</>
  );
  const describe = (w: Win, st: Set) => {
    const m = measure(st, w, zero());
    const parts = [`${fmtMoney(w.spend, cur)} spent`, `${fmtNum(w.results)} ${m.label.charAt(0).toLowerCase() + m.label.slice(1)}`.replace(/ instagram/, ' Instagram')];
    if (roasAlert) parts.push(`ROAS ${(roasOf(w) ?? 0).toFixed(2)} vs ${refRoas?.toFixed(2)} last week`);
    else parts.push(w.results > 0 ? `${costTxt(m.now.cost)} each vs ${refCost !== null ? fmtUnitCost(refCost, cur) : '—'} last week` : `nothing back (last week ${refCost !== null ? fmtUnitCost(refCost, cur) : '—'} each)`);
    if (!roasAlert && hasRevenue && w.spend > 0) parts.push(`ROAS ${(w.rev / w.spend).toFixed(2)}`);
    return parts.join(', ');
  };
  const fine = list.filter((st) => st.x <= 0 && st.r.spend > 0);
  // "Ads lost their spend" alerts: which ads were starved and which are winning now.
  const starvedIds = new Map<string, string>((a.metrics?.starved || []).map((x: any) => [String(x.id), x.why]));
  const winnerIds = new Set<string>((a.metrics?.winners || []).map((x: any) => String(x.id)));
  const isStarvedAlert = a.rule === 'starved_winner';

  return (
    <section className="alert-ads" aria-label="Ad sets and ads behind this alert">
      {isStarvedAlert ? (
        <div className="cause-box opp">
          <b>Give these a fair test</b>
          {[...starvedIds.entries()].map(([id, why]) => {
            const d = list.flatMap((st) => st.ads).find((x) => x.id === id);
            return <p key={id}><strong>{d?.name || id}</strong>{d ? <Status s={d.status} isNew={false} /> : null}: {why}.</p>;
          })}
          {winnerIds.size ? <p>Winning now: {[...winnerIds].map((id) => `"${list.flatMap((st) => st.ads).find((x) => x.id === id)?.name || id}"`).join(', ')}.</p> : null}
          <p className="small muted">Duplicate {starvedIds.size + winnerIds.size > 1 ? 'these ads' : 'it'} into a new ad set with its own equal budget (ABO) for 5–7 days, keep the current ad set running, then scale whichever keeps the lowest cost per result.</p>
        </div>
      ) : null}
      {a.entity_type !== 'ad' && mainSet && !isStarvedAlert ? (
        <div className="cause-box">
          <b>What's causing it</b>
          {!clearSet ? (
            <p>Spread across ad sets: {list.filter((st) => st.x > 0).slice(0, 3).map((st) => `"${st.name}" ${pctTxt(st.x / totalX)}`).join(', ')} of the {roasAlert ? 'missing revenue' : 'extra cost'}.</p>
          ) : (
            <p>
              {a.entity_type === 'campaign' ? <>Ad set <strong>{mainSet.name}</strong><Status s={mainSet.status} isNew={mainSet.isNew} />: </> : null}
              {describe(mainSet.r, mainSet)}.{' '}
              {list.length > 1
                ? <>That's {pctTxt(setShare)} of the {roasAlert ? 'missing revenue' : 'extra cost'} ({fmtMoney(mainSet.x, cur)}).</>
                : <>That's {fmtMoney(mainSet.x, cur)} {roasAlert ? 'less revenue' : 'more'} than last week's rate.</>}
            </p>
          )}
          {clearSet && mainAd && mainSet.ads.length > 1 ? (
            <p>
              Inside it, ad <strong>{mainAd.name}</strong><Status s={mainAd.status} isNew={mainAd.isNew} />: {describe(mainAd.r, mainSet)}
              {adShare < 0.995 ? `, ${pctTxt(adShare)} of this ad set's ${roasAlert ? 'gap' : 'extra cost'}` : ''}.
            </p>
          ) : null}
          {fine.length && list.length > 1 ? (
            <p className="small muted">Doing fine: {fine.slice(0, 3).map((st) => `"${st.name}"`).join(', ')}.</p>
          ) : null}
        </div>
      ) : null}

      <h3>{a.entity_type === 'ad' ? 'This ad' : 'Ad sets and ads'} <span className="small muted">last 7 days vs the 7 before</span></h3>
      {list.map((st) => {
        const isCauseSet = clearSet && mainSet?.id === st.id && a.entity_type !== 'ad' && !isStarvedAlert;
        return (
          <div key={st.id} className={`set-block ${isCauseSet ? 'is-cause' : ''}`}>
            {a.entity_type !== 'ad' ? (
              <div className="set-head">
                <div>
                  <span className="lvl-tag">Ad set</span> <span style={{ fontWeight: 600 }}>{st.name}</span><Status s={st.status} isNew={st.isNew} />
                  {isCauseSet && list.length > 1 ? <span className="st crit">Main cause</span> : null}
                  <div className="small muted">{st.setup ? `${setupLine(null, st.setup)} · ` : ''}
                    <a href={`https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${act}&selected_adset_ids=${st.id}`} target="_blank" rel="noreferrer">Ads Manager</a>
                  </div>
                </div>
                <Chips st={st} w={st.r} b={st.b} />
              </div>
            ) : null}
            <ul className="ad-list">
              {st.ads.map((d) => {
                const isCauseAd = isCauseSet && mainAd?.id === d.id && st.ads.length > 1;
                return (
                  <li key={d.id} className={isCauseAd ? 'is-cause' : undefined}>
                    <div className="adcell">
                      {d.thumb ? <img src={d.thumb} alt="" loading="lazy" /> : <span className="ph" />}
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontWeight: 500 }}>{d.name}</span><Status s={d.status} isNew={d.isNew} />
                        {isCauseAd && !isStarvedAlert ? <span className="st crit">Main cause</span> : null}
                        {starvedIds.has(d.id) ? <span className="st warn">Lost spend: test it</span> : null}
                        {winnerIds.has(d.id) ? <span className="st good">Winning now</span> : null}
                        <div className="small muted">
                          <a href={`https://adsmanager.facebook.com/adsmanager/manage/ads?act=${act}&selected_ad_ids=${d.id}`} target="_blank" rel="noreferrer">Ads Manager</a>
                        </div>
                      </div>
                    </div>
                    <Chips st={st} w={d.r} b={d.b} />
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {others.length ? (
        <>
          <h3 style={{ marginTop: 14 }}>Other goals in this campaign <span className="small muted">not part of this alert</span></h3>
          {others.map((st) => (
            <div key={st.id} className="set-block muted-block">
              <div className="set-head">
                <div>
                  <span className="lvl-tag">Ad set</span> <span style={{ fontWeight: 600 }}>{st.name}</span><Status s={st.status} isNew={st.isNew} />
                  <div className="small muted">{st.setup ? `${setupLine(null, st.setup)} · ` : ''}{st.ads.length} ad{st.ads.length === 1 ? '' : 's'} ·{' '}
                    <a href={`https://adsmanager.facebook.com/adsmanager/manage/adsets?act=${act}&selected_adset_ids=${st.id}`} target="_blank" rel="noreferrer">Ads Manager</a>
                  </div>
                </div>
                <Chips st={st} w={st.r} b={st.b} />
              </div>
            </div>
          ))}
        </>
      ) : null}
    </section>
  );
}
