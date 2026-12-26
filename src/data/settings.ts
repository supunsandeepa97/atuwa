// Small key/value settings, stored as JSON text.
import { iso } from './context.ts';
import type { Ctx } from './context.ts';
import { tx } from './db.ts';
import { fail } from './errors.ts';

export function getSetting<T>(ctx: Ctx, key: string, fallback: T): T {
  const row = ctx.db.prepare('select value from settings where key = ?').get<{ value: string }>(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(ctx: Ctx, key: string, value: unknown): void {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  if (json === undefined) fail('invalid', 'That setting value cannot be stored.', { key });
  tx(ctx.db, () => {
    ctx.db
      .prepare(
        'insert into settings (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at',
      )
      .run(key, json as string, iso(ctx));
  });
}
