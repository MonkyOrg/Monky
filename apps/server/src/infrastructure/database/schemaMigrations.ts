import fs from 'fs';
import path from 'path';
import type { IDatabaseDriver } from './SqliteWrapper';

/** Where this build keeps its migration files: next to the compiled code, or in the sources when run from them. */
export function migrationsDirectory(): string | null {
  for (const directory of [
    path.join(__dirname, 'migrations'),
    path.join(__dirname, '..', '..', '..', 'src', 'infrastructure', 'database', 'migrations'),
  ]) {
    if (fs.existsSync(directory)) return directory;
  }
  return null;
}

/** Migration files shipped with this build, in the order they apply. */
export function bundledMigrations(): string[] {
  const directory = migrationsDirectory();
  return directory ? fs.readdirSync(directory).filter((file) => file.endsWith('.sql')).sort() : [];
}

/** Versions in the migration ledger; empty when the database predates it. */
export function appliedMigrations(db: IDatabaseDriver): Set<string> {
  const applied = new Set<string>();
  const ledger: unknown = db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
  ).get();
  if (!ledger) return applied;
  for (const row of db.prepare('SELECT version FROM schema_migrations').all()) {
    const entry: unknown = row;
    if (entry && typeof entry === 'object' && 'version' in entry && typeof entry.version === 'string') {
      applied.add(entry.version);
    }
  }
  return applied;
}
