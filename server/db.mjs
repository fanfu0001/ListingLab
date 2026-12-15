import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(serverDir);

let databasePromise;

function integerEnv(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) ? value : fallback;
}

export function createId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

export async function migrateDatabase(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      phone TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
      terms_accepted_at TIMESTAMPTZ NOT NULL,
      privacy_accepted_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      csrf_token TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS verification_codes (
      id TEXT PRIMARY KEY,
      phone TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
      frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS project_draft_archives (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS project_drafts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS recharge_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      request_key TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      yuan NUMERIC(12,2) NOT NULL,
      credits INTEGER NOT NULL,
      mode TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id,request_key)
    );
    ALTER TABLE recharge_orders ALTER COLUMN yuan TYPE NUMERIC(12,2);
    CREATE TABLE IF NOT EXISTS credit_ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('credit', 'debit', 'refund', 'freeze', 'unfreeze')),
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      title TEXT NOT NULL,
      project_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      marketplace TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      image_count INTEGER NOT NULL,
      dimension_plan JSONB NOT NULL,
      model_ids JSONB NOT NULL,
      status TEXT NOT NULL,
      selling_points TEXT NOT NULL DEFAULT '',
      size_requirement TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      image_count INTEGER NOT NULL,
      dimension_plan JSONB NOT NULL,
      model_ids JSONB NOT NULL,
      size_requirement TEXT NOT NULL,
      quote JSONB NOT NULL,
      internal_prompt TEXT NOT NULL,
      reserved_credits INTEGER NOT NULL,
      status TEXT NOT NULL,
      status_label TEXT NOT NULL,
      progress INTEGER NOT NULL,
      settled BOOLEAN NOT NULL DEFAULT FALSE,
      results JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      original_name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE projects ADD COLUMN IF NOT EXISTS reference_upload_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS reference_upload_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE projects ADD COLUMN IF NOT EXISTS quick_mode BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS quick_mode BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS generation_provider TEXT NOT NULL DEFAULT 'mock';
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS error_message TEXT NOT NULL DEFAULT '';
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS generation_plan JSONB;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS generation_settings JSONB;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS acceptance JSONB;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS request_key TEXT;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS request_hash TEXT;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS project_settings JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS parent_job_id TEXT;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS delivery_versions JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS generation_attempts JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS attempt_base_count INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS attempt_target_count INTEGER;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS retry_request_key TEXT;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS last_submitted_at TIMESTAMPTZ;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS lease_owner TEXT;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    UPDATE jobs SET last_submitted_at=COALESCE(started_at,completed_at,created_at) WHERE last_submitted_at IS NULL AND retry_request_key IS NOT NULL;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE UNIQUE INDEX IF NOT EXISTS idx_job_request_key ON jobs(user_id,request_key);
    CREATE TABLE IF NOT EXISTS queue_control (
      id INTEGER PRIMARY KEY, paused BOOLEAN NOT NULL DEFAULT FALSE,
      concurrency INTEGER NOT NULL DEFAULT 1 CHECK(concurrency BETWEEN 1 AND 4),
      per_user_limit INTEGER NOT NULL DEFAULT 3 CHECK(per_user_limit BETWEEN 1 AND 20)
    );
    INSERT INTO queue_control(id) VALUES(1) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS supplier_tasks (
      job_id TEXT NOT NULL REFERENCES jobs(id), slot_index INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending', supplier_id TEXT, result_url TEXT,
      usage JSONB, error TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(job_id,slot_index)
    );
    ALTER TABLE supplier_tasks ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_id ON supplier_tasks(supplier_id) WHERE supplier_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS quality_samples (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), user_id TEXT NOT NULL REFERENCES users(id),
      category TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(job_id)
    );
    CREATE TABLE IF NOT EXISTS material_analyses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      upload_ids JSONB NOT NULL,
      plan JSONB NOT NULL,
      project_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS analysis_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      credits INTEGER NOT NULL CHECK (credits > 0),
      status TEXT NOT NULL,
      result JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_verification_phone ON verification_codes(phone, purpose, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_user_created ON projects(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_user_created ON jobs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON credit_ledger(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_uploads_user_created ON uploads(user_id, created_at DESC);
  `);
}

async function seedAdmin(db) {
  const phone = process.env.ADMIN_PHONE || "13800000000";
  const existing = await db.query("SELECT id FROM users WHERE phone = $1", [phone]);
  if (existing.rows.length) return;

  const userId = createId("usr");
  const credits = integerEnv("ADMIN_INITIAL_CREDITS", 10_000);
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO users
       (id, phone, display_name, role, terms_accepted_at, privacy_accepted_at)
       VALUES ($1, $2, $3, 'admin', NOW(), NOW())`,
      [userId, phone, "ListingLab 管理员"]
    );
    await tx.query("INSERT INTO wallets (user_id, balance) VALUES ($1, $2)", [userId, credits]);
    await tx.query(
      `INSERT INTO credit_ledger (id, user_id, type, amount, balance_after, title)
       VALUES ($1, $2, 'credit', $3, $3, $4)`,
      [createId("led"), userId, credits, "管理员初始测试积分"]
    );
  });
}

export function getWelcomeCredits() {
  return integerEnv("WELCOME_CREDITS", process.env.NODE_ENV === "production" ? 0 : 3_000);
}

async function createCloudDatabase() {
  const { Pool } = pg;
  const useSsl = process.env.DATABASE_SSL === "true";
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: integerEnv("DATABASE_POOL_MAX", 10),
    connectionTimeoutMillis: integerEnv("DATABASE_CONNECT_TIMEOUT_MS", 10_000),
    idleTimeoutMillis: integerEnv("DATABASE_IDLE_TIMEOUT_MS", 30_000),
    ...(useSsl ? { ssl: { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } } : {})
  });
  pool.on("error", (error) => console.error("Cloud database idle connection error:", error.message));
  await pool.query("SELECT 1");
  return {
    kind: "postgresql",
    query: (text, values) => pool.query(text, values),
    exec: (text) => pool.query(text),
    async transaction(action) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await action({ query: (text, values) => client.query(text, values) });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end()
  };
}

export async function getDb() {
  if (!databasePromise) {
    databasePromise = (async () => {
      if (process.env.DATABASE_URL) {
        const db = await createCloudDatabase();
        await migrateDatabase(db);
        await seedAdmin(db);
        return db;
      }
      const dataDir = path.resolve(process.env.DATABASE_DIR || path.join(projectRoot, "data", "pglite"));
      await mkdir(path.dirname(dataDir), { recursive: true });
      const db = await PGlite.create(dataDir);
      db.kind = "pglite";
      await migrateDatabase(db);
      await seedAdmin(db);
      return db;
    })();
  }
  return databasePromise;
}

export async function writeAudit(db, { actorUserId = null, action, targetType, targetId = null, metadata = {} }) {
  await db.query(
    `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [createId("aud"), actorUserId, action, targetType, targetId, JSON.stringify(metadata)]
  );
}
