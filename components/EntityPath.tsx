import { statusLabel, type PathItem } from '@/lib/status';

const LEVEL: Record<string, string> = { campaign: 'Campaign', adset: 'Ad set', ad: 'Ad' };

/** Campaign › ad set › ad, each with its current status (and "New" when it started in the last 7 days). */
export default function EntityPath({ path, compact = false }: { path: PathItem[]; compact?: boolean }) {
  if (!path.length) return null;
  return (
    <ul className={`epath ${compact ? 'compact' : ''}`}>
      {path.map((p) => {
        const s = statusLabel(p.status);
        return (
          <li key={p.level + p.id}>
            <span className="lvl">{LEVEL[p.level]}</span>
            <span className="nm" title={p.name}>{p.name}</span>
            <span className={`st ${s.tone}`}>{s.text}</span>
            {p.isNew ? <span className="st new" title={`First delivery ${p.firstDay}`}>New</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
