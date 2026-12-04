import { q, ensureSchema } from '@/lib/db';
import { saveMonitoredAccounts } from '@/app/actions';
import AccountPicker from '@/components/AccountPicker';
import { currentUser } from '@/lib/auth';
import { googleAuthEnabled } from '@/lib/session';
import { ACCOUNT_STATUS } from '@/lib/meta';
import { ago } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function Accounts() {
  await ensureSchema();
  const user = await currentUser();
  const canEdit = !googleAuthEnabled() || user?.role === 'admin';
  const rows = await q(`
    SELECT a.id, a.name, a.account_status, a.currency, a.enabled, a.last_synced_at, a.created_at,
      COALESCE((SELECT SUM(spend) FROM ad_daily d WHERE d.account_id=a.id AND d.date > (SELECT MAX(date) FROM ad_daily) - 7), 0) spend7,
      (SELECT COUNT(*) FROM alerts x WHERE x.account_id=a.id AND x.status='open') open
    FROM accounts a`);
  const data = rows
    .map((r) => ({
      id: r.id, name: r.name || r.id, currency: r.currency || '',
      status: !r.account_status || r.account_status === 1 ? 'Active' : ACCOUNT_STATUS[r.account_status] || `Status ${r.account_status}`,
      ok: !r.account_status || r.account_status === 1,
      spend7: Number(r.spend7), open: Number(r.open), enabled: !!r.enabled,
      synced: r.last_synced_at ? ago(r.last_synced_at) : 'never',
      isNew: Date.now() - new Date(r.created_at).getTime() < 7 * 86400000,
    }))
    .sort((x, y) => Number(y.spend7 > 0) - Number(x.spend7 > 0) || x.name.localeCompare(y.name));

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Accounts</h1>
          <p className="lede">
            Every ad account the Meta token can read. Tick the ones the team manages. Unticked accounts stop syncing and disappear from the brief,
            alerts, tracking and overview; their history is kept, so ticking one again picks up where it left off.
            {canEdit ? '' : ' Only admins can change this list.'}
          </p>
        </div>
      </header>
      <AccountPicker rows={data} action={saveMonitoredAccounts} canEdit={canEdit} />
      <p className="hint" style={{ marginTop: 14 }}>New accounts the token gains access to are monitored automatically and marked New for a week, so you can untick any the team doesn't manage.</p>
    </>
  );
}
