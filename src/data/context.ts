// What every data function receives. Tests pass an in-memory db and a fake clock.
import type { Sqlite } from './sqlite.ts';

export interface Ctx {
  db: Sqlite;
  /** The clock. Tests replace it to move time forward (trash purge, backups). */
  now: () => Date;
  /**
   * Folder that holds notes.db, files\ and backups\. Always passed in, never looked up:
   * tests use a temp folder, the app passes the user's AppData folder. null = no disk (memory tests).
   */
  dataDir: string | null;
}

/** Current time as stored in the database: ISO 8601, UTC, milliseconds. */
export function iso(ctx: Ctx): string {
  return ctx.now().toISOString();
}

export function isoDaysAgo(ctx: Ctx, days: number): string {
  return new Date(ctx.now().getTime() - days * 86_400_000).toISOString();
}
