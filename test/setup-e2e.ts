import 'dotenv/config';
import { e2eDatabaseUrl } from './e2e-database';

process.env.NODE_ENV = 'test';
// Never the local site's database: see e2e-database.ts.
const e2eUrl = e2eDatabaseUrl();
if (e2eUrl) {
  process.env.DATABASE_URL = e2eUrl;
}
process.env.LOG_LEVEL = 'silent';
process.env.AUTH_ALLOW_FAKE_GOOGLE = 'true';
process.env.CORS_ORIGINS = 'http://localhost:4200,http://localhost:4300';
// El e2e no usa Redis aunque exista en el entorno.
delete process.env.REDIS_URL;
process.env.THROTTLE_SCALE = '1000';
process.env.CMS_WEBHOOK_SECRET = 'e2e-cms-webhook-secret-0123456789abcdef';
process.env.PAYMENT_GATEWAY_MODE = 'fake';
process.env.BILLING_MODE = 'fake';
// S/ 700: boletas en PEN hasta ese total sin datos del cliente.
process.env.BILLING_ANONYMOUS_BOLETA_MAX_CENTS = '70000';
