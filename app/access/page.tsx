import { q, ensureSchema } from '@/lib/db';
import { requireAdmin, adminEmails, allowedDomains } from '@/lib/auth';
import { inviteUser, updateUser } from '@/app/actions';
import SubmitButton from '@/components/SubmitButton';
import { ago } from '@/lib/format';
import { googleAuthEnabled } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function Access() {
  if (!googleAuthEnabled()) {
    return (
      <div className="panel empty" style={{ textAlign: 'left', maxWidth: 640 }}>
        <strong>Turn on Google sign-in first</strong>
        Access is managed per Google account. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SESSION_SECRET and ADMIN_EMAILS in Vercel, then redeploy.
      </div>
    );
  }
  const me = await requireAdmin();
  await ensureSchema();
  const users = await q(`SELECT * FROM users ORDER BY active DESC, role, COALESCE(name, email)`);
  const envAdmins = adminEmails();
  const domains = allowedDomains();
  const active = users.filter((u) => u.active);
  const removed = users.filter((u) => !u.active);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Access</h1>
          <p className="lede">
            Who can sign in with Google. Admins can also manage this page; members can use everything else.
            {domains.length ? <> Anyone with a {domains.map((d) => `@${d}`).join(' or ')} Google account joins as a member on first sign-in.</> : ' Only people listed here can sign in.'}
          </p>
        </div>
      </header>

      <form action={inviteUser} className="panel invite">
        <label>
          Google account email
          <input name="email" type="email" required placeholder="name@company.com" />
        </label>
        <label>
          Role
          <select name="role" defaultValue="member">
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <SubmitButton className="primary" pending="Adding">Give access</SubmitButton>
      </form>

      <section className="section">
        <div className="section-head"><h2>People with access <span className="hint" style={{ fontWeight: 400 }}>{active.length}</span></h2></div>
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Person</th><th>Role</th><th>Last sign-in</th><th>Added by</th><th></th></tr></thead>
            <tbody>
              {active.map((u) => {
                const locked = u.email === me.email || envAdmins.includes(u.email);
                return (
                  <tr key={u.email}>
                    <td>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {u.picture ? <img src={u.picture} alt="" width="28" height="28" style={{ borderRadius: '50%' }} referrerPolicy="no-referrer" /> : <span className="me-i">{(u.name || u.email)[0].toUpperCase()}</span>}
                        <div><div style={{ fontWeight: 500 }}>{u.name || 'Not signed in yet'}{u.email === me.email ? ' (you)' : ''}</div><div className="small muted">{u.email}</div></div>
                      </div>
                    </td>
                    <td>
                      <span className={`tag ${u.role === 'admin' || envAdmins.includes(u.email) ? 'good' : ''}`}>{u.role === 'admin' || envAdmins.includes(u.email) ? 'Admin' : 'Member'}</span>
                      {envAdmins.includes(u.email) ? <div className="small muted">Set in ADMIN_EMAILS</div> : null}
                    </td>
                    <td className="small">{u.last_login_at ? ago(u.last_login_at) : <span className="muted">never</span>}</td>
                    <td className="small muted">{u.added_by === 'domain' ? 'Company domain' : u.added_by === 'settings' ? 'Settings' : u.added_by || '—'}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {locked ? null : (
                        <>
                          <form action={updateUser} style={{ display: 'inline' }}>
                            <input type="hidden" name="email" value={u.email} />
                            <input type="hidden" name="op" value={u.role === 'admin' ? 'make_member' : 'make_admin'} />
                            <SubmitButton className="quiet" pending="Saving">{u.role === 'admin' ? 'Make member' : 'Make admin'}</SubmitButton>
                          </form>
                          <form action={updateUser} style={{ display: 'inline' }}>
                            <input type="hidden" name="email" value={u.email} />
                            <input type="hidden" name="op" value="remove" />
                            <SubmitButton className="quiet danger" pending="Removing">Remove access</SubmitButton>
                          </form>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {removed.length ? (
        <section className="section">
          <div className="section-head"><h2>Removed</h2></div>
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="data">
              <tbody>
                {removed.map((u) => (
                  <tr key={u.email}>
                    <td><div style={{ fontWeight: 500 }}>{u.name || u.email}</div><div className="small muted">{u.email}</div></td>
                    <td className="small muted">Last sign-in {u.last_login_at ? ago(u.last_login_at) : 'never'}</td>
                    <td style={{ textAlign: 'right' }}>
                      <form action={updateUser}>
                        <input type="hidden" name="email" value={u.email} />
                        <input type="hidden" name="op" value="restore" />
                        <SubmitButton className="quiet" pending="Restoring">Restore access</SubmitButton>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <p className="hint" style={{ marginTop: 16 }}>Removing someone signs them out on their next page load.</p>
    </>
  );
}
