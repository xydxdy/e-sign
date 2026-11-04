import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

export default async function setup() {
  const connectionString =
    process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/esign_test";
  const pool = new Pool({ connectionString, max: 1 });
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  await pool.end();
}
