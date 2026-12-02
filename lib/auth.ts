// Who is signed in, and who is allowed in.
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { q, ensureSchema } from './db';
import { SESSION_COOKIE, verifySession, googleAuthEnabled } from './session';

export type User = { email: string; name: string | null; picture: string | null; role: 'admin' | 'member'; fromSettings: boolean };

const list = (v?: string) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export const adminEmails = () => list(process.env.ADMIN_EMAILS);
export const allowedDomains = () => list(process.env.ALLOWED_DOMAINS);

/**
 * Decide whether an email may sign in, creating or updating its user row.
 * Admins listed in ADMIN_EMAILS always get in. Invited users get in while active.
 * Anyone on an ALLOWED_DOMAINS domain joins as a member automatically.
 */
export async function admitUser(email: string, name?: string, picture?: string): Promise<{ ok: boolean; reason?: string }> {
  await ensureSchema();
  const e = email.toLowerCase();
  const [row] = await q(`SELECT * FROM users WHERE email=$1`, [e]);
  const isEnvAdmin = adminEmails().includes(e);
  if (row && !row.active && !isEnvAdmin) return { ok: false, reason: 'removed' };
  if (!row) {
    const domainOk = allowedDomains().includes(e.split('@')[1] || '');
    if (!isEnvAdmin && !domainOk) return { ok: false, reason: 'not_invited' };
    await q(`INSERT INTO users (email, name, picture, role, active, added_by) VALUES ($1,$2,$3,$4,TRUE,$5)`,
      [e, name ?? null, picture ?? null, isEnvAdmin ? 'admin' : 'member', isEnvAdmin ? 'settings' : 'domain']);
  }
  await q(`UPDATE users SET name=COALESCE($2,name), picture=COALESCE($3,picture), last_login_at=now(),
             role = CASE WHEN $4 THEN 'admin' ELSE role END, active = TRUE WHERE email=$1`,
    [e, name ?? null, picture ?? null, isEnvAdmin]);
  return { ok: true };
}

/** The signed-in user, re-checked against the database so removals take effect immediately. */
export async function currentUser(): Promise<User | null> {
  if (!googleAuthEnabled()) return null;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const s = await verifySession(token);
  if (!s) return null;
  await ensureSchema();
  const [u] = await q(`SELECT * FROM users WHERE email=$1`, [s.email.toLowerCase()]);
  const envAdmin = adminEmails().includes(s.email.toLowerCase());
  if (!u || (!u.active && !envAdmin)) return null;
  return { email: u.email, name: u.name, picture: u.picture, role: envAdmin ? 'admin' : u.role, fromSettings: envAdmin };
}

/** For server actions and pages that change access. */
export async function requireAdmin(): Promise<User> {
  const u = await currentUser();
  if (!u || u.role !== 'admin') redirect('/');
  return u;
}
