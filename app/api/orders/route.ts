import { NextResponse } from 'next/server';
import { q, ensureSchema } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * Receives each restaurant's real daily orders so tracking health can compare them with Meta.
 * Push from MetrixMate, BigQuery or n8n once a day:
 *
 *   POST /api/orders
 *   Authorization: Bearer <ORDERS_SECRET>   (falls back to CRON_SECRET)
 *   [{ "account_id": "act_123", "date": "2026-12-01", "orders": 84, "revenue": 152000, "source": "metrixmate" }, ...]
 */
export async function POST(req: Request) {
  const secret = process.env.ORDERS_SECRET || process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON: an array of { account_id, date, orders, revenue? }' }, { status: 400 });
  }
  const rows: any[] = Array.isArray(body) ? body : body?.rows;
  if (!Array.isArray(rows) || !rows.length) return NextResponse.json({ error: 'Send a non-empty array of rows' }, { status: 400 });

  const bad = rows.findIndex((r) => !r?.account_id || !/^\d{4}-\d{2}-\d{2}$/.test(String(r?.date)) || !isFinite(Number(r?.orders)));
  if (bad !== -1) return NextResponse.json({ error: `Row ${bad} needs account_id, date (YYYY-MM-DD) and a numeric orders` }, { status: 400 });

  await ensureSchema();
  const id = (s: string) => (String(s).startsWith('act_') ? String(s) : `act_${s}`);
  await q(
    `INSERT INTO account_orders (account_id,date,orders,revenue,source,updated_at)
     SELECT *, now() FROM unnest($1::text[],$2::date[],$3::numeric[],$4::numeric[],$5::text[])
     ON CONFLICT (account_id,date) DO UPDATE SET orders=EXCLUDED.orders, revenue=EXCLUDED.revenue, source=EXCLUDED.source, updated_at=now()`,
    [rows.map((r) => id(r.account_id)), rows.map((r) => r.date), rows.map((r) => Number(r.orders)),
      rows.map((r) => (r.revenue === undefined || r.revenue === null ? null : Number(r.revenue))), rows.map((r) => r.source ?? null)],
  );
  return NextResponse.json({ ok: true, stored: rows.length });
}
