import { worst, type Issue } from '@/lib/issues';

const SEV_TEXT: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const SRC_TEXT: Record<string, string> = { meta: 'From Meta', alert: 'Alert', check: 'Check' };

/** "⚠ 3 issues" that opens into each issue: what is wrong, why, and what to do. */
export default function IssueList({ issues, extra = 0, open = false }: { issues?: Issue[]; extra?: number; open?: boolean }) {
  const list = issues || [];
  if (!list.length && !extra) return null;
  if (!list.length) return <div className="iss-more small muted">{extra} issue{extra === 1 ? '' : 's'} in its ad sets / ads</div>;
  const w = worst(list)!;
  return (
    <details className={`issues sev-${w}`} open={open}>
      <summary>
        <span className="iss-dot" aria-hidden="true" />
        {list.length} issue{list.length === 1 ? '' : 's'}
        <span className="iss-top">· {list[0].title}</span>
        {extra ? <span className="small muted"> · +{extra} in its ad sets / ads</span> : null}
      </summary>
      <ul>
        {list.map((i) => (
          <li key={i.key} className={`sev-${i.sev}`}>
            <div className="iss-title">
              <span className={`sev-tag ${i.sev}`}>{SEV_TEXT[i.sev]}</span>
              <b>{i.title}</b>
              <span className="iss-src">{SRC_TEXT[i.source]}{i.alertId ? <> · <a href={`/alerts?id=${i.alertId}`}>open alert</a></> : null}</span>
            </div>
            {i.why ? <p className="iss-why">{i.why}</p> : null}
            <div className="iss-fix">
              <em>What to do</em>
              <ol>{i.fix.map((f, k) => <li key={k}>{f}</li>)}</ol>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
