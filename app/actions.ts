'use server';
import { slackDigest } from '@/lib/slack';
import { revalidatePath } from 'next/cache';
import { q, ensureSchema } from '@/lib/db';
import { runSync } from '@/lib/sync';
import { diagnoseAlert } from '@/lib/diagnose';
import { generateBrief } from '@/lib/brief';
import { suggestAngles } from '@/lib/creatives';
import { currentUser, requireAdmin, adminEmails } from '@/lib/auth';

// ── Which accounts the team monitors ─────────────────
export async function saveMonitoredAccounts(formData: FormData) {
  const me = await currentUser();
  const { googleAuthEnabled } = await import('@/lib/session');
  if (googleAuthEnabled() && me?.role !== 'admin') return;
  const all = formData.getAll('all').map(String);
  const on = new Set(formData.getAll('on').map(String));
  if (!all.length) return;
  await q(`UPDATE accounts SET enabled = (id = ANY($2::text[])) WHERE id = ANY($1::text[])`, [all, [...on].filter((id) => all.includes(id))]);
  revalidatePath('/', 'layout');
}

// ── Access management (admins only) ──────────────────
export async function inviteUser(formData: FormData) {
  const me = await requireAdmin();
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const role = formData.get('role') === 'admin' ? 'admin' : 'member';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
  await q(
    `INSERT INTO users (email, role, active, added_by) VALUES ($1,$2,TRUE,$3)
     ON CONFLICT (email) DO UPDATE SET role=EXCLUDED.role, active=TRUE`,
    [email, role, me.email],
  );
  revalidatePath('/access');
}

export async function updateUser(formData: FormData) {
  const me = await requireAdmin();
  const email = String(formData.get('email') || '').toLowerCase();
  const op = String(formData.get('op') || '');
  // You can't lock yourself out, and admins set in the environment are managed there.
  if (email === me.email || adminEmails().includes(email)) return;
  if (op === 'make_admin') await q(`UPDATE users SET role='admin' WHERE email=$1`, [email]);
  if (op === 'make_member') await q(`UPDATE users SET role='member' WHERE email=$1`, [email]);
  if (op === 'remove') await q(`UPDATE users SET active=FALSE WHERE email=$1`, [email]);
  if (op === 'restore') await q(`UPDATE users SET active=TRUE WHERE email=$1`, [email]);
  revalidatePath('/access');
}

export async function regenerateBrief() {
  await ensureSchema();
  await generateBrief();
  revalidatePath('/brief');
}

export async function creativeAngles(formData: FormData) {
  try {
    await suggestAngles(formData.get('accountId') as string);
  } catch {
    // error is stored and shown on the account page
  }
  revalidatePath('/', 'layout');
}

export async function syncNow(formData: FormData) {
  const accountId = (formData.get('accountId') as string) || undefined;
  await runSync('manual', { accountId });
  revalidatePath('/', 'layout');
}

export async function postSlackNow() {
  await requireAdmin();
  await slackDigest({ force: true });
  revalidatePath('/runs');
}

export async function resolveAlert(formData: FormData) {
  const id = Number(formData.get('id'));
  const note = (formData.get('note') as string) || null;
  const me = await currentUser();
  await q(`UPDATE alerts SET status='resolved', resolved_at=now(), resolved_note=$2, resolved_by=$3 WHERE id=$1`, [id, note, me?.name || me?.email || null]);
  revalidatePath('/', 'layout');
}

export async function snoozeAlert(formData: FormData) {
  const id = Number(formData.get('id'));
  const hours = Number(formData.get('hours') || 24);
  await q(`UPDATE alerts SET status='snoozed', snoozed_until=now() + ($2 || ' hours')::interval WHERE id=$1`, [id, String(hours)]);
  revalidatePath('/', 'layout');
}

export async function reopenAlert(formData: FormData) {
  const id = Number(formData.get('id'));
  const [a] = await q(`SELECT fingerprint FROM alerts WHERE id=$1`, [id]);
  // Only one live alert per fingerprint is allowed; if a newer one exists, leave this one closed.
  const [live] = await q(`SELECT id FROM alerts WHERE fingerprint=$1 AND status IN ('open','snoozed')`, [a?.fingerprint]);
  if (!live) await q(`UPDATE alerts SET status='open', resolved_at=NULL, snoozed_until=NULL WHERE id=$1`, [id]);
  revalidatePath('/', 'layout');
}

export async function diagnose(formData: FormData) {
  const id = Number(formData.get('id'));
  try {
    await diagnoseAlert(id);
  } catch {
    // error is stored on the alert and shown in the UI
  }
  revalidatePath('/', 'layout');
}

export async function saveAccountSettings(formData: FormData) {
  await ensureSchema();
  const id = formData.get('id') as string;
  const n = (k: string) => {
    const v = (formData.get(k) as string)?.trim();
    return v ? Number(v) : null;
  };
  const primary = ((formData.get('primary_action') as string) || '').trim() || null;
  const enabled = formData.get('enabled') === 'on';
  await q(
    `UPDATE accounts SET history_from = CASE WHEN primary_action IS DISTINCT FROM $5 THEN NULL ELSE history_from END,
       target_cpa=$2, target_roas=$3, min_spend=$4, primary_action=$5, enabled=$6 WHERE id=$1`,
    [id, n('target_cpa'), n('target_roas'), n('min_spend'), primary, enabled],
  );
  revalidatePath('/', 'layout');
}
