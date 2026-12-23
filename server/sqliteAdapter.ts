/**
 * Cross-runtime SQLite adapter supporting both Node 22 (node:sqlite) and Bun (bun:sqlite)
 * with full FTS5 support.
 */

export interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export async function openSqliteDatabase(dbPath: string): Promise<SqliteDatabase> {
  const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
  if (isBun) {
    // Dynamic import avoids Vite/Node static bundling errors on bun:sqlite
    const bunSqliteModule = 'bun:sqlite';
    const mod = (await import(/* @vite-ignore */ bunSqliteModule)) as {
      Database: new (path: string) => SqliteDatabase;
    };
    return new mod.Database(dbPath);
  }

  const nodeSqliteModule = 'node:sqlite';
  const mod = (await import(/* @vite-ignore */ nodeSqliteModule)) as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  return new mod.DatabaseSync(dbPath);
}
