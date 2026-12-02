import 'dotenv/config';
import { execSync } from 'node:child_process';
import { e2eDatabaseUrl } from './e2e-database';

/** Creates the e2e database if needed and brings it up to date, once per run (Prisma creates it when missing). */
export default function globalSetup(): void {
  const url = e2eDatabaseUrl();
  if (!url || process.env.CI) {
    return; // CI migrates its own database before running the tests
  }

  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'ignore',
  });
}
