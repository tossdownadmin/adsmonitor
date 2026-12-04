import { currentUser } from '@/lib/auth';
import { googleAuthEnabled } from '@/lib/session';

export const dynamic = 'force-dynamic';

const ITEMS = [
  { href: '/settings/accounts', title: 'Accounts', text: 'Choose which ad accounts the team monitors. Unticked accounts disappear from every screen and from Slack.' },
  { href: '/settings/sync-log', title: 'Sync log', text: 'Every sync, scheduled or manual, and the last Slack post. Post to Slack from here.' },
  { href: '/settings/skills', title: 'Skills', text: 'The playbooks Claude follows when it diagnoses each kind of alert.' },
  { href: '/settings/access', title: 'Access', text: 'Who can sign in, and who is an admin.', admin: true },
  { href: '/settings/help', title: 'Help', text: 'What every alert means, how numbers are calculated, and what to do first.' },
];

export default async function Settings() {
  const user = await currentUser();
  const isAdmin = !googleAuthEnabled() || user?.role === 'admin';
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="lede">Setup screens that you don't need every day.</p>
        </div>
      </header>
      <div className="settings-grid">
        {ITEMS.filter((i) => !i.admin || isAdmin).map((i) => (
          <a key={i.href} href={i.href} className="card settings-card">
            <b>{i.title}</b>
            <span>{i.text}</span>
          </a>
        ))}
      </div>
    </>
  );
}
