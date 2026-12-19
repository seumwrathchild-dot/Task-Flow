import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function isBenignIdleDisconnect(err: Error & { code?: string }): boolean {
  const code = err.code || '';
  const msg = err.message || '';
  return (
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    msg.includes('Connection terminated unexpectedly') ||
    msg.includes('Connection terminated')
  );
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      allowExitOnIdle: true,
    });

    global._postgresPool.on('error', (err: Error & { code?: string }) => {
      // Cloud SQL Developer edition scales to zero when idle; pg.Pool automatically
      // discards terminated idle clients and opens a fresh connection on the next query.
      if (isBenignIdleDisconnect(err)) {
        return;
      }
      console.warn('SQL pool idle client error:', err.message || err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
