/**
 * Platform-agnostic SQLite execution bridge compatible with:
 * - Node.js built-in `node:sqlite` (`DatabaseSync`) for desktop engine tests & CLI tools
 * - Tauri 2 desktop `@tauri-apps/plugin-sql` bridge on Windows POS workstations
 *
 * All queries MUST use parameterized `?` placeholders (never interpolated user input).
 */
export interface SqliteExecutor {
  execute(sql: string, params?: unknown[]): Promise<void>;
  queryAll<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

export interface SqliteMigration {
  version: number;
  name: string;
  up(db: SqliteExecutor): Promise<void>;
}

async function hasColumn(
  db: SqliteExecutor,
  tableName: string,
  columnName: string
): Promise<boolean> {
  // tableName is strictly a static internal schema identifier from migrations below
  const rows = await db.queryAll<{ name: string }>(`PRAGMA table_info(${tableName})`);
  return rows.some((row) => row.name === columnName);
}

/**
 * Versioned, non-destructive SQLite migrations (v1 -> v2 -> v3) for RetailFlow Desktop POS.
 * Preserves all existing cached products, offline cash sales, and sync queue items across upgrades.
 */
export const SQLITE_MIGRATIONS: SqliteMigration[] = [
  {
    version: 1,
    name: 'v1_initial_offline_catalog_and_queue',
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS products (
          id INTEGER PRIMARY KEY,
          sku TEXT NOT NULL,
          barcode TEXT,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          unit_price_cents INTEGER NOT NULL,
          stock_quantity INTEGER NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          version INTEGER NOT NULL DEFAULT 1,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await db.execute(
        `CREATE INDEX IF NOT EXISTS idx_products_sku ON products (LOWER(sku));`
      );
      await db.execute(
        `CREATE INDEX IF NOT EXISTS idx_products_barcode ON products (LOWER(barcode));`
      );

      await db.execute(`
        CREATE TABLE IF NOT EXISTS shop_cache (
          key TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS sync_queue (
          id TEXT PRIMARY KEY,
          entity TEXT NOT NULL,
          operation TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT
        );
      `);
      await db.execute(
        `CREATE INDEX IF NOT EXISTS idx_sync_queue_created_at ON sync_queue (created_at);`
      );
    },
  },
  {
    version: 2,
    name: 'v2_hardware_print_audit_and_queue_dead_letter',
    async up(db) {
      if (!(await hasColumn(db, 'sync_queue', 'status'))) {
        await db.execute(
          `ALTER TABLE sync_queue ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';`
        );
      }
      if (!(await hasColumn(db, 'sync_queue', 'last_attempt_at'))) {
        await db.execute(`ALTER TABLE sync_queue ADD COLUMN last_attempt_at TEXT;`);
      }
      if (!(await hasColumn(db, 'sync_queue', 'max_attempts'))) {
        await db.execute(
          `ALTER TABLE sync_queue ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 5;`
        );
      }

      await db.execute(`
        CREATE TABLE IF NOT EXISTS print_jobs (
          id TEXT PRIMARY KEY,
          sale_number TEXT NOT NULL,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS hardware_audit_events (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS hardware_snapshot (
          key TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          cached_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS terminals (
          id INTEGER PRIMARY KEY,
          code TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS device_registrations (
          terminal_code TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS payment_attempts (
          client_sale_uuid TEXT PRIMARY KEY,
          idempotency_key TEXT NOT NULL,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: 'v3_offline_cash_sales_conflicts_device_identity_and_crash_recovery',
    async up(db) {
      if (!(await hasColumn(db, 'sync_queue', 'operation_id'))) {
        await db.execute(`ALTER TABLE sync_queue ADD COLUMN operation_id TEXT;`);
        await db.execute(`UPDATE sync_queue SET operation_id = id WHERE operation_id IS NULL;`);
      }
      if (!(await hasColumn(db, 'sync_queue', 'next_retry_at'))) {
        await db.execute(`ALTER TABLE sync_queue ADD COLUMN next_retry_at TEXT;`);
      }
      if (!(await hasColumn(db, 'sync_queue', 'lease_id'))) {
        await db.execute(`ALTER TABLE sync_queue ADD COLUMN lease_id TEXT;`);
      }
      if (!(await hasColumn(db, 'sync_queue', 'device_id'))) {
        await db.execute(`ALTER TABLE sync_queue ADD COLUMN device_id TEXT;`);
      }

      await db.execute(`
        CREATE TABLE IF NOT EXISTS offline_cash_sales (
          client_sale_uuid TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL UNIQUE,
          local_receipt_ref TEXT NOT NULL,
          sync_status TEXT NOT NULL DEFAULT 'pending_sync',
          server_sale_number TEXT,
          occurred_at TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await db.execute(
        `CREATE INDEX IF NOT EXISTS idx_offline_sales_status ON offline_cash_sales (sync_status, occurred_at);`
      );

      await db.execute(`
        CREATE TABLE IF NOT EXISTS sync_conflicts (
          id TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          entity TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          payload_json TEXT NOT NULL,
          detected_at TEXT NOT NULL,
          resolved_at TEXT
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS device_identity (
          key TEXT PRIMARY KEY,
          device_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      await db.execute(`
        CREATE TABLE IF NOT EXISTS checkout_checkpoints (
          id TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
];

export const LATEST_SQLITE_SCHEMA_VERSION =
  SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1].version;

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  appliedVersions: number[];
}

/**
 * Runs pending SQLite migrations up to `targetVersion` (default: latest) inside atomic
 * transactions, recording each applied version in `schema_migrations`.
 */
export async function runSqliteMigrations(
  db: SqliteExecutor,
  targetVersion: number = LATEST_SQLITE_SCHEMA_VERSION
): Promise<MigrationRunResult> {
  await db.execute(`PRAGMA journal_mode = WAL;`);
  await db.execute(`PRAGMA foreign_keys = ON;`);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = await db.queryAll<{ version: number }>(
    `SELECT version FROM schema_migrations ORDER BY version ASC`
  );
  const appliedSet = new Set(appliedRows.map((r) => Number(r.version)));
  const fromVersion = appliedRows.length > 0 ? Math.max(...appliedSet) : 0;
  const appliedVersions: number[] = [];

  for (const migration of SQLITE_MIGRATIONS) {
    if (migration.version > targetVersion) break;
    if (appliedSet.has(migration.version)) continue;

    await db.transaction(async () => {
      await migration.up(db);
      await db.execute(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
        [migration.version, migration.name, new Date().toISOString()]
      );
    });
    appliedVersions.push(migration.version);
  }

  const toVersion =
    appliedVersions.length > 0
      ? appliedVersions[appliedVersions.length - 1]
      : fromVersion;

  return {
    fromVersion,
    toVersion,
    appliedVersions,
  };
}

export async function getSqliteSchemaVersion(db: SqliteExecutor): Promise<number> {
  const row = await db.queryOne<{ max_version: number | null }>(
    `SELECT MAX(version) AS max_version FROM schema_migrations`
  );
  return Number(row?.max_version ?? 0);
}
