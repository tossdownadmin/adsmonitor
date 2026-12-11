// Server-rendered SVG charts. No chart library needed.

/** Colour for a day's CPA relative to the account's own 14-day CPA. Theme-aware via CSS variables. */
export function deviationColor(dev: number | null, noResults: boolean): string {
  if (noResults) return 'var(--heat-bad)';
  if (dev === null || !isFinite(dev)) return 'var(--heat-neutral)';
  const pct = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 100);
  if (dev < 0) return `color-mix(in oklab, var(--heat-good) ${pct(-dev / 0.5)}%, var(--heat-neutral))`;
  if (dev <= 0.5) return `color-mix(in oklab, var(--heat-warn) ${pct(dev / 0.5)}%, var(--heat-neutral))`;
  return `color-mix(in oklab, var(--heat-bad) ${pct((dev - 0.5) / 0.5)}%, var(--heat-warn))`;
}

export function Sparkline({ values, color = 'var(--accent)', height = 34 }: { values: (number | null)[]; color?: string; height?: number }) {
  const w = 160;
  const pts = values.map((v, i) => [i, v] as const).filter(([, v]) => v !== null && isFinite(v as number)) as [number, number][];
  if (pts.length < 2) return <svg viewBox={`0 0 ${w} ${height}`} aria-hidden="true" />;
  const ys = pts.map((p) => p[1]);
  const min = Math.min(...ys), max = Math.max(...ys);
  const x = (i: number) => (i / (values.length - 1)) * (w - 4) + 2;
  const y = (v: number) => (max === min ? height / 2 : height - 3 - ((v - min) / (max - min)) * (height - 6));
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" style={{ stroke: color }} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={x(last[0])} cy={y(last[1])} r="2.5" style={{ fill: color }} />
    </svg>
  );
}

/** Daily spend bars with CPA line; the last 7 days (the rules' "recent" window) are shaded. */
export function SpendCpaChart({ days, currency }: { days: { date: string; spend: number; results: number }[]; currency: string }) {
  const W = 900, H = 220, L = 52, R = 52, T = 14, B = 28;
  if (!days.length) return <div className="empty">No delivery in the last 14 days.</div>;
  const iw = W - L - R, ih = H - T - B;
  const n = days.length;
  const bw = (iw / n) * (n > 40 ? 0.75 : 0.62);
  const maxSpend = Math.max(...days.map((d) => d.spend), 1);
  const cpas = days.map((d) => (d.results > 0 ? d.spend / d.results : null));
  const maxCpa = Math.max(...cpas.filter((c): c is number => c !== null), 1);
  const cx = (i: number) => L + (iw / n) * (i + 0.5);
  const ys = (v: number) => T + ih - (v / maxSpend) * ih;
  const yc = (v: number) => T + ih - (v / maxCpa) * ih;
  const line = cpas.map((c, i) => (c === null ? null : `${cx(i).toFixed(1)},${yc(c).toFixed(1)}`));
  const segs: string[] = [];
  let cur: string[] = [];
  line.forEach((p) => { if (p) cur.push(p); else if (cur.length) { segs.push(cur.join(' ')); cur = []; } });
  if (cur.length) segs.push(cur.join(' '));
  const fmt = (v: number) => (v === 0 ? '0' : v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : v.toFixed(0));
  const recentX = L + (iw / n) * Math.max(0, n - 7);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Daily spend and cost per result, last 14 days">
      <rect x={recentX} y={T - 6} width={L + iw - recentX} height={ih + 6} rx="4" style={{ fill: 'var(--chart-band)' }} />
      <text x={n > 20 ? recentX - 6 : recentX + 6} y={T + 6} fontSize="11" textAnchor={n > 20 ? 'end' : 'start'} style={{ fill: 'var(--muted)' }}>Last 7 days</text>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={L} x2={L + iw} y1={T + ih - f * ih} y2={T + ih - f * ih} style={{ stroke: 'var(--line-soft)' }} />
          <text x={L - 8} y={T + ih - f * ih + 4} fontSize="11" style={{ fill: 'var(--muted)' }} textAnchor="end">{fmt(maxSpend * f)}</text>
          <text x={L + iw + 8} y={T + ih - f * ih + 4} fontSize="11" style={{ fill: 'var(--accent)' }}>{fmt(maxCpa * f)}</text>
        </g>
      ))}
      {days.map((d, i) => (
        <g key={d.date}>
          <rect x={cx(i) - bw / 2} y={ys(d.spend)} width={bw} height={T + ih - ys(d.spend)} rx="2" style={{ fill: d.spend > 0 && d.results === 0 ? 'var(--chart-bar-bad)' : 'var(--chart-bar)' }}>
            <title>{`${d.date}: ${currency} ${d.spend.toFixed(0)} spend, ${d.results} results`}</title>
          </rect>
          {(n - 1 - i) % Math.max(1, Math.ceil(n / 10)) !== 0 ? null : (
            <text x={cx(i)} y={H - 8} fontSize="11" style={{ fill: 'var(--muted)' }} textAnchor="middle">{d.date.slice(5)}</text>
          )}
        </g>
      ))}
      {segs.map((s, i) => <polyline key={i} points={s} fill="none" strokeWidth="2" strokeLinejoin="round" style={{ stroke: 'var(--accent)' }} />)}
      {cpas.map((c, i) => (c === null ? null : <circle key={i} cx={cx(i)} cy={yc(c)} r="3" strokeWidth="1.8" style={{ fill: 'var(--surface)', stroke: 'var(--accent)' }} />))}
    </svg>
  );
}

/**
 * Daily spend (bars) and cost per result (line) for one goal, with a hover card per day that says
 * how the day compares and, when it stands out, which ads and campaigns caused it.
 */
export function GoalChart({ days, currency, unit, per1k, notes, recentDays = 7 }: {
  days: { date: string; spend: number; value: number }[]; currency: string; unit: string; per1k: boolean;
  notes: Record<string, { headline: string; lines: string[]; flag: string | null }>; recentDays?: number;
}) {
  const W = 900, H = 230, L = 52, R = 60, T = 14, B = 28;
  if (!days.length) return <div className="empty">No delivery in this period.</div>;
  const iw = W - L - R, ih = H - T - B;
  const n = days.length;
  const bw = (iw / n) * (n > 40 ? 0.75 : 0.62);
  const maxSpend = Math.max(...days.map((d) => d.spend), 1);
  const costs = days.map((d) => (d.value > 0 ? (per1k ? (d.spend / d.value) * 1000 : d.spend / d.value) : null));
  const maxCost = Math.max(...costs.filter((c): c is number => c !== null), 0.0001);
  const cx = (i: number) => L + (iw / n) * (i + 0.5);
  const ys = (v: number) => T + ih - (v / maxSpend) * ih;
  const yc = (v: number) => T + ih - (v / maxCost) * ih;
  const pts = costs.map((c, i) => (c === null ? null : `${cx(i).toFixed(1)},${yc(c).toFixed(1)}`));
  const segs: string[] = [];
  let cur: string[] = [];
  pts.forEach((p) => { if (p) cur.push(p); else if (cur.length) { segs.push(cur.join(' ')); cur = []; } });
  if (cur.length) segs.push(cur.join(' '));
  const fmt = (v: number) => (v === 0 ? '0' : v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(v >= 0.1 ? 2 : 3));
  const recentX = L + (iw / n) * Math.max(0, n - recentDays);

  return (
    <div className="goalchart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Daily spend and cost per ${unit}`}>
        {n > recentDays ? <rect x={recentX} y={T - 6} width={L + iw - recentX} height={ih + 6} rx="4" style={{ fill: 'var(--chart-band)' }} /> : null}
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={L + iw} y1={T + ih - f * ih} y2={T + ih - f * ih} style={{ stroke: 'var(--line-soft)' }} />
            <text x={L - 8} y={T + ih - f * ih + 4} fontSize="11" style={{ fill: 'var(--muted)' }} textAnchor="end">{fmt(maxSpend * f)}</text>
            <text x={L + iw + 8} y={T + ih - f * ih + 4} fontSize="11" style={{ fill: 'var(--accent)' }}>{fmt(maxCost * f)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const flag = notes[d.date]?.flag;
          return (
            <g key={d.date}>
              <rect x={cx(i) - bw / 2} y={ys(d.spend)} width={bw} height={T + ih - ys(d.spend)} rx="2"
                style={{ fill: d.spend > 0 && d.value === 0 ? 'var(--chart-bar-bad)' : 'var(--chart-bar)' }} />
              {flag ? <circle cx={cx(i)} cy={T + 2} r="3.5" style={{ fill: flag === 'spike' || flag === 'cheap' ? 'var(--good)' : 'var(--high)' }} /> : null}
              {(n - 1 - i) % Math.max(1, Math.ceil(n / 10)) !== 0 ? null : (
                <text x={cx(i)} y={H - 8} fontSize="11" style={{ fill: 'var(--muted)' }} textAnchor="middle">{d.date.slice(5)}</text>
              )}
            </g>
          );
        })}
        {segs.map((s, i) => <polyline key={i} points={s} fill="none" strokeWidth="2" strokeLinejoin="round" style={{ stroke: 'var(--accent)' }} />)}
        {costs.map((c, i) => (c === null ? null : <circle key={i} cx={cx(i)} cy={yc(c)} r="3" strokeWidth="1.8" style={{ fill: 'var(--surface)', stroke: 'var(--accent)' }} />))}
      </svg>
      {/* Hover areas, one per day, positioned in % so they line up with the SVG at any width */}
      <div className="gc-hover" style={{ left: `${(L / W) * 100}%`, right: `${(R / W) * 100}%`, top: `${(T / H) * 100}%`, bottom: `${(B / H) * 100}%` }}>
        {days.map((d, i) => {
          const note = notes[d.date];
          return (
            <div key={d.date} className="gc-col" tabIndex={0}>
              <div className={`gc-tip ${i > n * 0.6 ? 'left' : ''}`}>
                <b>{d.date}</b>
                <span>{note?.headline}</span>
                {note?.lines.length ? (
                  <>
                    <em>{note.flag === 'spike' ? 'Why it jumped' : note.flag === 'dip' ? 'Why it dropped' : note.flag === 'costly' ? 'Why it was expensive' : 'Why it was cheap'}</em>
                    <ul>{note.lines.map((l, k) => <li key={k}>{l}</li>)}</ul>
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
