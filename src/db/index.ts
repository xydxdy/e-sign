import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

// Survives dev hot-reloads and is reused across requests on a warm Fluid instance.
const globalForDb = globalThis as unknown as { __esignPool?: Pool; __esignDb?: Db };

export function getPool(): Pool {
  if (!globalForDb.__esignPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    globalForDb.__esignPool = new Pool({
      connectionString,
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idleTimeoutMillis: 20_000,
    });
  }
  return globalForDb.__esignPool;
}

export function getDb(): Db {
  if (!globalForDb.__esignDb) {
    globalForDb.__esignDb = drizzle(getPool(), { schema });
  }
  return globalForDb.__esignDb;
}

export async function closeDb(): Promise<void> {
  await globalForDb.__esignPool?.end();
  globalForDb.__esignPool = undefined;
  globalForDb.__esignDb = undefined;
}
