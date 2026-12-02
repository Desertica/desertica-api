/**
 * The database the e2e tests use. Locally they used to share `DATABASE_URL` with `../dev.sh`, and every run
 * wiped the tours and departures of the local site. Now they use the same server with `_e2e` added to the
 * database name (`desertica` → `desertica_e2e`). CI keeps its own throwaway database as it is, and
 * `E2E_DATABASE_URL` overrides both.
 */
export function e2eDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.E2E_DATABASE_URL) {
    return env.E2E_DATABASE_URL;
  }

  const base = env.DATABASE_URL;
  if (!base || env.CI) {
    return base;
  }

  const url = new URL(base);
  const name = url.pathname.replace(/^\//, '');
  if (name && !name.endsWith('_e2e')) {
    url.pathname = `/${name}_e2e`;
  }

  return url.toString();
}
