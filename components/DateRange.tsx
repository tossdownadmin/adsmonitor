import { rangeQuery, type Range } from '@/lib/range';

/** Preset periods plus a custom From/To. Comparisons always use the previous period of equal length. */
export default function DateRange({ base, range, presets = [7, 14, 30, 90], keep = {} }: {
  base: string; range: Range; presets?: number[]; keep?: Record<string, string | undefined>;
}) {
  return (
    <div className="daterange">
      <nav className="segmented" aria-label="Date range">
        {presets.map((n) => (
          <a key={n} href={`${base}${rangeQuery({ days: n }, keep)}`} aria-current={!range.custom && range.days === n ? 'page' : undefined}>{n} days</a>
        ))}
      </nav>
      <form method="get" action={base} className="custom">
        {Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
        <label>From <input type="date" name="from" defaultValue={range.from} required /></label>
        <label>To <input type="date" name="to" defaultValue={range.to} required /></label>
        <button type="submit">Apply</button>
      </form>
      <span className="small muted">Compared with {range.pfrom === range.pto ? range.pfrom : `${range.pfrom} – ${range.pto}`}</span>
    </div>
  );
}
