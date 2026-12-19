import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import { profiles } from '../src/db/schema.ts';
import { importTaskflowSnapshot } from '../lib/snapshot-import.ts';
import { ensureSeeded, type PublicProfile } from '../lib/taskflow-store.ts';

function usage(): never {
  console.error(
    'Usage: npx tsx scripts/import-snapshot.ts <snapshot.json> [--dry-run] [--attachments-dir <dir>]',
  );
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  let snapshotPath: string | null = null;
  let dryRun = false;
  let attachmentsDir: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--attachments-dir') {
      const next = args[i + 1];
      if (!next) usage();
      attachmentsDir = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--')) {
      console.error(`Unknown option: ${arg}`);
      usage();
    } else if (!snapshotPath) {
      snapshotPath = path.resolve(arg);
    } else {
      usage();
    }
  }

  if (!snapshotPath) usage();

  await ensureSeeded();

  const adminRows = await db
    .select()
    .from(profiles)
    .where(eq(profiles.role, 'admin'))
    .limit(1);

  if (adminRows.length === 0) {
    throw new Error('No seeded admin profile found in Cloud SQL PostgreSQL.');
  }

  const adminRow = adminRows[0];
  const adminActor: PublicProfile = {
    id: adminRow.id,
    name: adminRow.name,
    login_id: adminRow.loginId,
    email: adminRow.email ?? null,
    role: 'admin',
    created_at: adminRow.createdAt.toISOString(),
  };

  const rawText = await fs.readFile(snapshotPath, 'utf-8');
  const parsed = JSON.parse(rawText);

  const summary = await importTaskflowSnapshot(parsed, adminActor, {
    dryRun,
    attachmentsDir,
  });

  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch((err) => {
    console.error('Snapshot import failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
