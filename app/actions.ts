'use server';
import { revalidatePath } from 'next/cache';
import { q, ensureSchema } from '@/lib/db';
import { runSync } from '@/lib/sync';
import { diagnoseAlert } from '@/lib/diagnose';
import { generateBrief } from '@/lib/brief';
import { suggestAngles } from '@/lib/creatives';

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

export async function resolveAlert(formData: FormData) {
  const id = Number(formData.get('id'));
  const note = (formData.get('note') as string) || null;
  await q(`UPDATE alerts SET status='resolved', resolved_at=now(), resolved_note=$2 WHERE id=$1`, [id, note]);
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
