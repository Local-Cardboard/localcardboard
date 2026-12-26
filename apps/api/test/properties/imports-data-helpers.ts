import type { SQL } from "drizzle-orm";
import { connectForImport } from "@/db/import-client";
import { rows, type Db } from "@/db/query";
import type { ImportDb } from "@/db/staging";

export type Ask = <T>(query: SQL) => Promise<T[]>;

// An import's connection that calls `before` ahead of each statement of the save, with the
// statement, its place from 0, and a way to ask Postgres in the save's own transaction.
// Real Postgres only.
export function watchingSave(
  before: (statement: SQL, place: number, ask: Ask) => Promise<void>,
): ImportDb {
  const connection = connectForImport();
  return {
    withSession: (work) =>
      connection.withSession((db, stage) => {
        const transaction = db.transaction.bind(db);
        db.transaction = ((save: (tx: Db) => Promise<unknown>) =>
          transaction((tx) => {
            const execute = tx.execute.bind(tx);
            const ask: Ask = (query) => rows({ execute } as unknown as Db, query);
            let place = 0;
            tx.execute = (async (statement: SQL) => {
              await before(statement, place++, ask);
              return execute(statement);
            }) as unknown as typeof tx.execute;
            return save(tx);
          })) as typeof db.transaction;
        return work(db, stage);
      }),
  };
}
