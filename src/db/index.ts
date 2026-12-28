import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isSqlEnvConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST']?.trim() &&
      process.env['SQL_USER']?.trim() &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME']?.trim()
  );
}

const TRANSIENT_POOL_ERROR_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', '57P01', '57P02', '57P03']);

function isTransientIdleDisconnect(err: Error & { code?: string }): boolean {
  if (err.code && TRANSIENT_POOL_ERROR_CODES.has(err.code)) return true;
  return /Connection terminated unexpectedly|server closed the connection unexpectedly|Client has encountered a connection error|Terminating connection due to administrator command/i.test(
    err.message || ''
  );
}

export const createPool = () => {
  if (!global._postgresPool) {
    const rawPort = process.env['SQL_PORT']?.trim();
    const parsedPort = rawPort ? Number(rawPort) : undefined;
    const rawSsl = (process.env['SQL_SSL'] || '').trim().toLowerCase();
    const sslEnabled = rawSsl === 'true' || rawSsl === '1' || rawSsl === 'require';
    const rejectUnauthorized =
      (process.env['SQL_SSL_REJECT_UNAUTHORIZED'] || '').trim().toLowerCase() !== 'false';

    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      ...(parsedPort && Number.isFinite(parsedPort) ? { port: parsedPort } : {}),
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      ...(sslEnabled ? { ssl: { rejectUnauthorized } } : {}),
      max: 10,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      allowExitOnIdle: false,
    });

    global._postgresPool.on('error', (err: Error & { code?: string }) => {
      const codeSuffix = err.code ? ` (${err.code})` : '';
      if (isTransientIdleDisconnect(err)) {
        // Expected when Cloud SQL Developer scales to zero or drops an idle TCP socket;
        // pg.Pool discards the dead client and creates a fresh connection on the next query.
        console.warn(`[SQL Pool] Idle connection closed${codeSuffix}: ${err.message}. Pool will reconnect automatically.`);
        return;
      }
      console.error(`[SQL Pool] Idle client error${codeSuffix}: ${err.message}`);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });

export async function closePool(): Promise<void> {
  if (global._postgresPool) {
    const p = global._postgresPool;
    global._postgresPool = undefined;
    await p.end();
  }
}
