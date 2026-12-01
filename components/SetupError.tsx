export default function SetupError({ e }: { e: any }) {
  return (
    <div className="panel empty" style={{ maxWidth: 640, margin: '60px auto', textAlign: 'left', padding: 28 }}>
      <strong>The app can't reach its database</strong>
      <p style={{ margin: '6px 0 12px' }} className="err">{String(e?.message || e)}</p>
      <p style={{ margin: 0, color: 'var(--ink-2)' }}>
        Add a Postgres database in Vercel (Storage, then Neon) so <code>DATABASE_URL</code> is set, then redeploy. The README lists every setting the app needs.
      </p>
    </div>
  );
}
