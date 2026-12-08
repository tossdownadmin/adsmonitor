/**
 * Date range chosen in the UI (?from=YYYY-MM-DD&to=YYYY-MM-DD, or ?days=N), always compared with the
 * previous period of the same length. Days are complete account days that exist in ad_daily
 * (up to the last synced day, at most 90 days back).
 */
export type Range = {
  from: string; to: string; days: number; // selected period, inclusive
  pfrom: string; pto: string; // previous period of equal length
  label: string; // "last 7 days", "1–14 Dec"
  custom: boolean;
};

const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const t0 = (d: string) => new Date(d + 'T00:00:00Z').getTime();
const valid = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(t0(d));

export function parseRange(sp: Record<string, string | undefined>, maxd: string | null, defaultDays = 7): Range {
  const last = maxd || iso(Date.now() - DAY);
  const earliest = iso(t0(last) - 89 * DAY);
  let from: string, to: string, custom = false;
  if (valid(sp.from) && valid(sp.to)) {
    from = sp.from! < earliest ? earliest : sp.from!;
    to = sp.to! > last ? last : sp.to!;
    if (from > to) [from, to] = [to, from];
    custom = true;
  } else {
    const n = Math.min(90, Math.max(1, Number(sp.days) || defaultDays));
    to = last;
    from = iso(t0(last) - (n - 1) * DAY);
  }
  const days = Math.round((t0(to) - t0(from)) / DAY) + 1;
  const pto = iso(t0(from) - DAY);
  const pfrom = iso(t0(from) - days * DAY);
  const fmt = (d: string) => new Date(t0(d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const label = custom ? `${fmt(from)} – ${fmt(to)}` : `last ${days} day${days === 1 ? '' : 's'}`;
  return { from, to, days, pfrom, pto, label, custom };
}

/** Every date in [from, to]. */
export function datesIn(from: string, to: string) {
  const out: string[] = [];
  for (let t = t0(from); t <= t0(to); t += DAY) out.push(iso(t));
  return out;
}

/** Query string for a range, keeping other params. */
export function rangeQuery(r: { from?: string; to?: string; days?: number }, keep: Record<string, string | undefined> = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(keep)) if (v) p.set(k, v);
  if (r.days) p.set('days', String(r.days));
  if (r.from && r.to) { p.set('from', r.from); p.set('to', r.to); }
  const s = p.toString();
  return s ? `?${s}` : '';
}
