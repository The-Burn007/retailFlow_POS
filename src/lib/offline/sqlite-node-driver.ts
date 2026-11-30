import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SqliteExecutor } from './sqlite-migrations.ts';
import { SqliteOfflineStorageAdapter } from './sqlite-adapter.ts';

function toSqlParams(params: unknown[] = []): SQLInputValue[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }
    return JSON.stringify(value);
  });
}

/**
 * Real SQLite 3 executor powered by Node.js built-in `node:sqlite` (`DatabaseSync`).
 * Used for desktop-storage verification, crash-recovery tests, and SQLite schema migration tests
 * without requiring native C++ binary compilation.
 *
 * NOTE: Never import this file from browser-only React components.
 */
export class NodeSqliteExecutor implements SqliteExecutor {
  private readonly db: DatabaseSync;
  private inTransaction = false;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
  }

  async execute(sql: string, params: unknown[] = []): Promise<void> {
    if (params.length === 0) {
      this.db.exec(sql);
      return;
    }
    const stmt = this.db.prepare(sql);
    stmt.run(...toSqlParams(params));
  }

  async queryAll<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...toSqlParams(params)) as T[];
  }

  async queryOne<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...toSqlParams(params)) as T | undefined;
    return row ?? null;
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if connection already closed
      }
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export function createNodeSqliteStorageAdapter(filename: string): SqliteOfflineStorageAdapter {
  return new SqliteOfflineStorageAdapter(new NodeSqliteExecutor(filename));
}
