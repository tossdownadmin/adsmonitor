import { loadSkills } from '@/lib/skills';
import { RULE_LABEL } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default function Skills() {
  const skills = loadSkills();
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Skills</h1>
          <p className="lede">
            The playbooks Claude reads before diagnosing an alert. Each one is a <code>skills/&lt;name&gt;/SKILL.md</code> file in the repository;
            edit or add a file, push, and it applies from the next deploy.
          </p>
        </div>
      </header>
      <div className="stack">
        {skills.map((s) => (
          <details key={s.slug} className="panel">
            <summary>
              <span>
                <span style={{ fontWeight: 600 }}>{s.name}</span>
                <span className="hint" style={{ display: 'block' }}>{s.description}</span>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {s.slug === '_core' ? <span className="tag good">Used for every alert</span>
                    : s.slug === 'creative-angles' ? <span className="tag good">Used for creative ideas</span>
                    : s.slug === 'daily-brief' ? <span className="tag good">Used for the daily brief</span>
                    : s.rules.map((r) => <span key={r} className="tag">{RULE_LABEL[r] || r}</span>)}
                </span>
              </span>
              <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </summary>
            <pre className="skill-body">{s.body}</pre>
          </details>
        ))}
      </div>
    </>
  );
}
