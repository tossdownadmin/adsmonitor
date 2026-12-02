'use client';
import { useMemo, useState } from 'react';
import SubmitButton from './SubmitButton';

type Row = { id: string; name: string; status: string; ok: boolean; currency: string; spend7: number; open: number; synced: string; enabled: boolean; isNew: boolean };

export default function AccountPicker({ rows, action, canEdit }: { rows: Row[]; action: (fd: FormData) => Promise<void>; canEdit: boolean }) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(rows.filter((r) => r.enabled).map((r) => r.id)));
  const [query, setQuery] = useState('');
  const [onlySpending, setOnlySpending] = useState(false);
  const initial = useMemo(() => new Set(rows.filter((r) => r.enabled).map((r) => r.id)), [rows]);
  const changed = rows.filter((r) => checked.has(r.id) !== initial.has(r.id)).length;

  const shown = rows.filter((r) =>
    (!onlySpending || r.spend7 > 0) &&
    (!query || r.name.toLowerCase().includes(query.toLowerCase()) || r.id.includes(query)));

  const toggle = (id: string) => setChecked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const setAll = (ids: string[], on: boolean) => setChecked((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; });
  const fmt = (n: number, cur: string) => (n > 0 ? `${cur} ${n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : Math.round(n)}` : '—');

  return (
    <form action={action}>
      {rows.map((r) => <input key={r.id} type="hidden" name="all" value={r.id} />)}
      {[...checked].map((id) => <input key={id} type="hidden" name="on" value={id} />)}

      <div className="picker-bar">
        <input type="search" placeholder="Search accounts" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search accounts" />
        <label className="picker-check"><input type="checkbox" checked={onlySpending} onChange={(e) => setOnlySpending(e.target.checked)} /> Spent in the last 7 days</label>
        {canEdit ? (
          <>
            <button type="button" className="quiet" onClick={() => setAll(shown.map((r) => r.id), true)}>Tick shown</button>
            <button type="button" className="quiet" onClick={() => setAll(shown.map((r) => r.id), false)}>Untick shown</button>
          </>
        ) : null}
        <span className="hint" style={{ marginLeft: 'auto' }}>{checked.size} of {rows.length} monitored</span>
        {canEdit ? <SubmitButton className="primary" pending="Saving">{changed ? `Save ${changed} change${changed === 1 ? '' : 's'}` : 'Saved'}</SubmitButton> : null}
      </div>

      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="data picker">
          <thead>
            <tr><th style={{ width: 44 }}></th><th>Account</th><th>Meta status</th><th className="num">Spend, 7 days</th><th className="num">Open alerts</th><th>Last synced</th></tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const on = checked.has(r.id);
              return (
                <tr key={r.id} className={on ? '' : 'off'} onClick={canEdit ? () => toggle(r.id) : undefined} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
                  <td><input type="checkbox" checked={on} disabled={!canEdit} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} aria-label={`Monitor ${r.name}`} /></td>
                  <td>
                    <span style={{ fontWeight: 600 }}>{r.name}</span>{r.isNew ? <span className="tag good" style={{ marginLeft: 8 }}>New</span> : null}
                    <div className="small muted">{r.id}</div>
                  </td>
                  <td className={`small ${r.ok ? '' : 'err'}`}>{r.status}</td>
                  <td className="num">{fmt(r.spend7, r.currency)}</td>
                  <td className="num">{r.open || '—'}</td>
                  <td className="small muted">{r.synced}</td>
                </tr>
              );
            })}
            {!shown.length ? <tr><td colSpan={6} className="empty">No accounts match.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </form>
  );
}
