import { liveTracking, TRACKING_RULES } from '@/lib/events-manager';
import { seenAt } from '@/lib/rules';
import { fmtNum } from '@/lib/format';

const KEY_EVENTS = ['Purchase', 'Lead', 'CompleteRegistration', 'InitiateCheckout', 'AddToCart', 'Contact', 'Schedule', 'ViewContent', 'PageView'];

/** Events Manager, checked live: when the pixel / dataset last received each event. */
export default async function TrackingCheck({ a }: { a: any }) {
  if ((!TRACKING_RULES.includes(a.rule) && a.rule !== 'zero_results') || a.rule === 'orders_gap') return null;
  const data = await liveTracking(a);
  if (!data.length) return null;
  const hoursAgo = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : Infinity);
  return (
    <section className="em-check" aria-label="Events Manager check">
      <h3>Events Manager, checked {data[0].error ? 'at the last sync' : 'just now'}</h3>
      {data.map((d) => {
        const silent = hoursAgo(d.lastAny) > 24;
        const events = [...d.events].sort((x, y) => {
          const ix = KEY_EVENTS.indexOf(x.event), iy = KEY_EVENTS.indexOf(y.event);
          return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy);
        }).slice(0, 8);
        return (
          <div key={d.id} className="em-ds">
            <div className={`em-head ${silent ? 'bad' : 'ok'}`}>
              <b>{d.name}</b> <span className="small muted">({d.id})</span>
              <div>Last event of any kind: <strong>{seenAt(d.lastAny)}</strong></div>
            </div>
            {events.length ? (
              <table className="data em-table">
                <thead><tr><th>Event</th><th>Last received</th><th className="num">Last 24 h</th><th className="num">Per day, 7 days</th></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.event} className={hoursAgo(e.last) > 48 ? 'stale' : undefined}>
                      <td>{e.event}</td>
                      <td>{seenAt(e.last)}</td>
                      <td className="num">{d.error ? '—' : fmtNum(e.last24h)}</td>
                      <td className="num">{d.error ? '—' : fmtNum(e.perDay7d, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="small muted">No events received in the last 7 days.</p>}
            {d.error ? <p className="small muted">Couldn't reach Meta just now ({d.error}); showing the last sync.</p> : null}
          </div>
        );
      })}
    </section>
  );
}
