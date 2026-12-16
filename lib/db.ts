import { neon } from '@neondatabase/serverless';
import { Pool } from 'pg';

// Neon URLs use Neon's HTTP driver (best on Vercel serverless). Any other Postgres URL
// (Supabase, RDS, local) uses a small node-postgres pool.
let neonSql: ReturnType<typeof neon> | null = null;
let pgPool: Pool | null = null;

function url() {
  const u = process.env.DATABASE_URL;
  if (!u) throw new Error('DATABASE_URL is not set');
  return u;
}

/** Run a parameterised query ($1, $2 …) and return rows. */
export async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const u = url();
  if (u.includes('neon.tech')) {
    if (!neonSql) neonSql = neon(u);
    const res: any = await (neonSql as any).query(text, params);
    return (Array.isArray(res) ? res : res?.rows ?? []) as T[];
  }
  if (!pgPool) {
    const local = /localhost|127\.0\.0\.1/.test(u);
    pgPool = new Pool({ connectionString: u, max: 3, ssl: local ? undefined : { rejectUnauthorized: false } });
  }
  const res = await pgPool.query(text, params);
  return res.rows as T[];
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,                 -- act_123
    name TEXT,
    platform TEXT NOT NULL DEFAULT 'meta',
    currency TEXT,
    timezone TEXT,
    account_status INT,
    disable_reason INT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    primary_action TEXT,                 -- set by the team; overrides auto
    primary_action_auto TEXT,            -- detected during sync
    target_cpa NUMERIC,
    target_roas NUMERIC,
    min_spend NUMERIC,                   -- minimum 3-day spend before rules fire; null = auto
    last_synced_at TIMESTAMPTZ,
    last_sync_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS ad_daily (
    account_id TEXT NOT NULL,
    date DATE NOT NULL,
    ad_id TEXT NOT NULL,
    ad_name TEXT,
    adset_id TEXT,
    adset_name TEXT,
    campaign_id TEXT,
    campaign_name TEXT,
    spend NUMERIC NOT NULL DEFAULT 0,
    impressions BIGINT NOT NULL DEFAULT 0,
    clicks BIGINT NOT NULL DEFAULT 0,
    link_clicks BIGINT NOT NULL DEFAULT 0,
    reach BIGINT NOT NULL DEFAULT 0,
    results NUMERIC NOT NULL DEFAULT 0,
    revenue NUMERIC NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, date, ad_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ad_daily_campaign ON ad_daily (account_id, campaign_id, date)`,
  `ALTER TABLE ad_daily ADD COLUMN IF NOT EXISTS follows NUMERIC NOT NULL DEFAULT 0`,
  `ALTER TABLE ad_daily ADD COLUMN IF NOT EXISTS engagements NUMERIC NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS campaign_window (
    account_id TEXT NOT NULL, campaign_id TEXT NOT NULL, win TEXT NOT NULL, since DATE, until DATE,
    name TEXT, objective TEXT, result_type TEXT, spend NUMERIC, impressions BIGINT, reach BIGINT, frequency NUMERIC,
    link_clicks BIGINT, results NUMERIC, revenue NUMERIC, follows NUMERIC, engagements NUMERIC, engagers NUMERIC,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, campaign_id, win))`,
  `CREATE TABLE IF NOT EXISTS adset_7d (
    account_id TEXT NOT NULL,
    adset_id TEXT NOT NULL,
    adset_name TEXT,
    campaign_name TEXT,
    spend NUMERIC,
    impressions BIGINT,
    reach BIGINT,
    frequency NUMERIC,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, adset_id)
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    account_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT,
    objective TEXT,
    effective_status TEXT,
    daily_budget NUMERIC,
    lifetime_budget NUMERIC,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS ad_issues (
    account_id TEXT NOT NULL,
    ad_id TEXT NOT NULL,
    ad_name TEXT,
    campaign_name TEXT,
    adset_name TEXT,
    effective_status TEXT,
    feedback JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, ad_id)
  )`,
  `CREATE TABLE IF NOT EXISTS alerts (
    id BIGSERIAL PRIMARY KEY,
    fingerprint TEXT NOT NULL,           -- rule:entity  (one live alert per fingerprint)
    account_id TEXT NOT NULL,
    rule TEXT NOT NULL,
    severity TEXT NOT NULL,              -- critical | high | medium | low
    entity_type TEXT NOT NULL,           -- account | campaign | adset | ad
    entity_id TEXT,
    entity_name TEXT,
    title TEXT NOT NULL,
    detail TEXT,
    metrics JSONB,
    status TEXT NOT NULL DEFAULT 'open', -- open | snoozed | resolved | auto_resolved
    snoozed_until TIMESTAMPTZ,
    diagnosis JSONB,
    diagnosed_at TIMESTAMPTZ,
    diagnosis_error TEXT,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    resolved_note TEXT
  )`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS live_adsets INT`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS created_time TIMESTAMPTZ`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS adset_daily_budget NUMERIC`,
  `ALTER TABLE adset_7d ADD COLUMN IF NOT EXISTS campaign_id TEXT`,
  `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS history_from DATE`,
  `CREATE TABLE IF NOT EXISTS pixels (
    account_id TEXT NOT NULL, pixel_id TEXT NOT NULL, name TEXT, last_fired_time TIMESTAMPTZ, is_unavailable BOOLEAN,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, pixel_id))`,
  `CREATE TABLE IF NOT EXISTS pixel_events (
    account_id TEXT NOT NULL, pixel_id TEXT NOT NULL, date DATE NOT NULL, event TEXT NOT NULL, count BIGINT NOT NULL,
    PRIMARY KEY (account_id, pixel_id, date, event))`,
  `CREATE TABLE IF NOT EXISTS account_orders (
    account_id TEXT NOT NULL, date DATE NOT NULL, orders NUMERIC NOT NULL, revenue NUMERIC, source TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, date))`,
  `CREATE TABLE IF NOT EXISTS health_history (
    account_id TEXT NOT NULL, day DATE NOT NULL, score INT NOT NULL, band TEXT, reasons JSONB,
    PRIMARY KEY (account_id, day))`,
  `CREATE TABLE IF NOT EXISTS briefs (
    id BIGSERIAL PRIMARY KEY, day DATE NOT NULL, content JSONB, facts JSONB, error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS ad_creatives (
    account_id TEXT NOT NULL, ad_id TEXT NOT NULL, name TEXT, effective_status TEXT, thumbnail_url TEXT,
    title TEXT, body TEXT, object_type TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, ad_id))`,
  `CREATE TABLE IF NOT EXISTS creative_ideas (
    account_id TEXT PRIMARY KEY, ideas JSONB, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY, name TEXT, picture TEXT, role TEXT NOT NULL DEFAULT 'member', active BOOLEAN NOT NULL DEFAULT TRUE,
    added_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_login_at TIMESTAMPTZ)`,
  `ALTER TABLE alerts ADD COLUMN IF NOT EXISTS resolved_by TEXT`,
  `ALTER TABLE ad_daily ADD COLUMN IF NOT EXISTS result_type TEXT`,
  `CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  // One-time: re-pull history so older days get Meta's own result type too.
  `WITH m AS (INSERT INTO app_meta (key) VALUES ('objective_results_v1') ON CONFLICT DO NOTHING RETURNING 1)
   UPDATE accounts SET history_from = NULL WHERE EXISTS (SELECT 1 FROM m)`,
  // Re-pull history once so every campaign gets Meta's own result (results field fix).
  `WITH m AS (INSERT INTO app_meta (key) VALUES ('instagram_follows_v2') ON CONFLICT DO NOTHING RETURNING 1)
   UPDATE accounts SET history_from = NULL WHERE EXISTS (SELECT 1 FROM m)`,
  `WITH m AS (INSERT INTO app_meta (key) VALUES ('follows_engagements_v1') ON CONFLICT DO NOTHING RETURNING 1)
   UPDATE accounts SET history_from = NULL WHERE EXISTS (SELECT 1 FROM m)`,
  `WITH m AS (INSERT INTO app_meta (key) VALUES ('meta_results_field_v2') ON CONFLICT DO NOTHING RETURNING 1)
   UPDATE accounts SET history_from = NULL WHERE EXISTS (SELECT 1 FROM m)`,
  `CREATE TABLE IF NOT EXISTS slack_digests (
    id BIGSERIAL PRIMARY KEY,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    run_id BIGINT,
    new_count INT, open_count INT, fixed_count INT,
    ok BOOLEAN NOT NULL DEFAULT FALSE,
    error TEXT
  )`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS bid_strategy TEXT`,
  `CREATE TABLE IF NOT EXISTS adset_structure (
    account_id TEXT NOT NULL, adset_id TEXT NOT NULL, campaign_id TEXT, name TEXT,
    optimization_goal TEXT, destination_type TEXT, bid_strategy TEXT,
    daily_budget NUMERIC, lifetime_budget NUMERIC, learning_status TEXT, targeting JSONB,
    audience_lower BIGINT, audience_upper BIGINT, audience_checked_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, adset_id))`,
  // Every ad set's setup (kept after it stops, so past delivery is still judged on its own goal).
  `CREATE TABLE IF NOT EXISTS adset_setup (
    account_id TEXT NOT NULL, adset_id TEXT NOT NULL, campaign_id TEXT, name TEXT,
    optimization_goal TEXT, destination_type TEXT, promoted_event TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, adset_id))`,
  `UPDATE adset_structure SET audience_lower = NULL, audience_upper = NULL WHERE audience_upper < 0`,
  `CREATE TABLE IF NOT EXISTS crm_feeds (
    account_id TEXT NOT NULL, dataset_id TEXT NOT NULL, name TEXT, last_fired_time TIMESTAMPTZ, adsets INT,
    error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, dataset_id))`,
  `ALTER TABLE pixels ADD COLUMN IF NOT EXISTS used_by_ads BOOLEAN NOT NULL DEFAULT FALSE`,
  // Current status of every campaign / ad set / ad that delivered recently or sits in an open alert.
  `CREATE TABLE IF NOT EXISTS entity_status (
    account_id TEXT NOT NULL, id TEXT NOT NULL, level TEXT, name TEXT, effective_status TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, id))`,
  `ALTER TABLE pixels ADD COLUMN IF NOT EXISTS adset_ids TEXT[] NOT NULL DEFAULT '{}'`,
  `ALTER TABLE pixels ADD COLUMN IF NOT EXISTS last_events JSONB`,
  `ALTER TABLE entity_status ADD COLUMN IF NOT EXISTS meta_flags JSONB`,
  `ALTER TABLE pixels ADD COLUMN IF NOT EXISTS optimised_event TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS alerts_live_fp ON alerts (fingerprint) WHERE status IN ('open','snoozed')`,
  `CREATE INDEX IF NOT EXISTS alerts_status ON alerts (status, severity)`,
  `CREATE TABLE IF NOT EXISTS sync_runs (
    id BIGSERIAL PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    trigger TEXT,
    accounts_ok INT DEFAULT 0,
    accounts_failed INT DEFAULT 0,
    alerts_new INT DEFAULT 0,
    alerts_auto_resolved INT DEFAULT 0,
    diagnosed INT DEFAULT 0,
    log TEXT
  )`,
];

let schemaReady: Promise<void> | null = null;

/** Creates tables on first use, so there is no separate migration step. */
export function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const stmt of SCHEMA) await q(stmt);
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}
