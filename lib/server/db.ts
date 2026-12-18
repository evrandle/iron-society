import { Pool, type PoolClient } from "pg";

declare global { var ironPool: Pool | undefined; }
export const db = globalThis.ironPool ?? new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
if (process.env.NODE_ENV !== "production") globalThis.ironPool = db;
export async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
export const now = () => process.env.IRON_CLOCK && process.env.IRON_DEMO === "1" ? new Date(process.env.IRON_CLOCK) : new Date();
export class Problem extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}
