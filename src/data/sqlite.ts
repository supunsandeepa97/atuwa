// The ONLY file that imports node:sqlite. If Electron's Node turns out not to have it,
// swap the body of openSqlite for another binding and nothing else changes.
import { DatabaseSync } from 'node:sqlite';

export type SqlValue = string | number | bigint | null | Uint8Array;

export interface Statement {
  get<T = Record<string, unknown>>(...params: SqlValue[]): T | undefined;
  all<T = Record<string, unknown>>(...params: SqlValue[]): T[];
  run(...params: SqlValue[]): { changes: number };
}

export interface Sqlite {
  exec(sql: string): void;
  /** Statements are cached by their SQL text, so call this freely inside loops. */
  prepare(sql: string): Statement;
  close(): void;
}

export function openSqlite(file: string): Sqlite {
  const native = new DatabaseSync(file);
  const cache = new Map<string, Statement>();
  return {
    exec(sql) {
      native.exec(sql);
    },
    prepare(sql) {
      let wrapped = cache.get(sql);
      if (!wrapped) {
        const st = native.prepare(sql);
        wrapped = {
          // node:sqlite hands back objects with no prototype; copy them into plain objects
          // so they compare and spread like any other object.
          get: (...p) => {
            const row = st.get(...(p as any[]));
            return (row === undefined ? undefined : { ...row }) as any;
          },
          all: (...p) => st.all(...(p as any[])).map((row: any) => ({ ...row })) as any,
          run: (...p) => ({ changes: Number(st.run(...(p as any[])).changes) }),
        };
        cache.set(sql, wrapped);
      }
      return wrapped;
    },
    close() {
      cache.clear();
      native.close();
    },
  };
}
