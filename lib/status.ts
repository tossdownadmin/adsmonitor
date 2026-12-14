import { q } from './db';

export type Tone = 'good' | 'warn' | 'crit' | 'muted';

/** Meta's effective_status in plain words, with a tone for the chip. */
export function statusLabel(raw: string | null | undefined): { text: string; tone: Tone } {
  switch (String(raw || '').toUpperCase()) {
    case 'ACTIVE': return { text: 'Active', tone: 'good' };
    case 'PAUSED': return { text: 'Paused', tone: 'muted' };
    case 'CAMPAIGN_PAUSED': return { text: 'Off (campaign paused)', tone: 'muted' };
    case 'ADSET_PAUSED': return { text: 'Off (ad set paused)', tone: 'muted' };
    case 'ARCHIVED': return { text: 'Archived', tone: 'muted' };
    case 'DELETED': return { text: 'Deleted', tone: 'muted' };
    case 'PENDING_REVIEW': case 'IN_PROCESS': return { text: 'In review', tone: 'warn' };
    case 'PREAPPROVED': return { text: 'Approved, starting', tone: 'warn' };
    case 'PENDING_BILLING_INFO': return { text: 'Billing needed', tone: 'crit' };
    case 'DISAPPROVED': return { text: 'Rejected', tone: 'crit' };
    case 'WITH_ISSUES': return { text: 'Has issues', tone: 'crit' };
    case '': return { text: 'Status unknown', tone: 'muted' };
    default: { const t = String(raw).toLowerCase().replace(/_/g, ' '); return { text: t.charAt(0).toUpperCase() + t.slice(1), tone: 'muted' }; }
  }
}

export type PathItem = { level: 'campaign' | 'adset' | 'ad'; id: string; name: string; status: string | null; isNew: boolean; firstDay: string | null };

/**
 * For each alert on a campaign / ad set / ad: the chain campaign › ad set › ad it sits in, each with its
 * current status and whether it is new (first delivery in the last 7 days).
 */
export async function alertPaths(alerts: { id: any; account_id: string; entity_type: string; entity_id: string | null }[]) {
  const out = new Map<string, PathItem[]>();
  const want = alerts.filter((a) => a.entity_id && ['campaign', 'adset', 'ad'].includes(a.entity_type));
  if (!want.length) return out;
  const col: Record<string, string> = { campaign: 'campaign_id', adset: 'adset_id', ad: 'ad_id' };
  const lookups = await Promise.all(['campaign', 'adset', 'ad'].map((lvl) => {
    const ids = want.filter((a) => a.entity_type === lvl).map((a) => String(a.entity_id));
    if (!ids.length) return Promise.resolve([] as any[]);
    return q(`SELECT ${col[lvl]} eid, account_id, MAX(campaign_id) campaign_id, MAX(campaign_name) campaign_name,
                ${lvl === 'campaign' ? 'NULL' : 'MAX(adset_id)'} adset_id, ${lvl === 'campaign' ? 'NULL' : 'MAX(adset_name)'} adset_name,
                ${lvl === 'ad' ? 'MAX(ad_id)' : 'NULL'} ad_id, ${lvl === 'ad' ? 'MAX(ad_name)' : 'NULL'} ad_name
              FROM ad_daily WHERE ${col[lvl]} = ANY($1::text[]) GROUP BY 1, 2`, [ids]);
  }));
  const parents = new Map<string, any>();
  for (const list of lookups) for (const r of list) parents.set(`${r.account_id}|${r.eid}`, r);

  const ids = new Set<string>();
  for (const r of parents.values()) for (const x of [r.campaign_id, r.adset_id, r.ad_id]) if (x) ids.add(String(x));
  const idList = [...ids];
  const [statuses, campStatus, adStatus, firsts] = await Promise.all([
    q(`SELECT id, effective_status, name FROM entity_status WHERE id = ANY($1::text[])`, [idList]),
    q(`SELECT id, effective_status FROM campaigns WHERE id = ANY($1::text[])`, [idList]),
    q(`SELECT ad_id id, effective_status FROM ad_creatives WHERE ad_id = ANY($1::text[])`, [idList]),
    q(`SELECT id, MIN(first)::text first, MAX(last)::text last FROM (
         SELECT campaign_id id, MIN(date) first, MAX(date) last FROM ad_daily WHERE campaign_id = ANY($1::text[]) AND spend > 0 GROUP BY 1
         UNION ALL SELECT adset_id, MIN(date), MAX(date) FROM ad_daily WHERE adset_id = ANY($1::text[]) AND spend > 0 GROUP BY 1
         UNION ALL SELECT ad_id, MIN(date), MAX(date) FROM ad_daily WHERE ad_id = ANY($1::text[]) AND spend > 0 GROUP BY 1) t GROUP BY id`, [idList]),
  ]);
  // Freshest source wins: the status pull, then the active-only lists (present there = active).
  const st = new Map<string, string>();
  for (const r of campStatus) st.set(String(r.id), r.effective_status);
  for (const r of adStatus) st.set(String(r.id), r.effective_status);
  for (const r of statuses) if (r.effective_status) st.set(String(r.id), r.effective_status);
  const first = new Map(firsts.map((r) => [String(r.id), r.first as string]));
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const item = (level: PathItem['level'], id: string | null, name: string | null): PathItem | null =>
    id ? { level, id: String(id), name: name || String(id), status: st.get(String(id)) ?? null, isNew: !!first.get(String(id)) && first.get(String(id))! > weekAgo, firstDay: first.get(String(id)) ?? null } : null;

  for (const a of want) {
    const r = parents.get(`${a.account_id}|${a.entity_id}`);
    if (!r) continue;
    out.set(String(a.id), [item('campaign', r.campaign_id, r.campaign_name), item('adset', r.adset_id, r.adset_name), item('ad', r.ad_id, r.ad_name)].filter(Boolean) as PathItem[]);
  }
  return out;
}
