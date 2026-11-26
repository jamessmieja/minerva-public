// Shared setup for the Vercel function in this folder ([name].js). Files starting with _ are not routes.
import { createApi } from './_lib/api-handlers.mjs';
import { adminDb, adminAuth, adminAppCheck, sheetsCredentials } from './_lib/admin.mjs';
import { GoogleSheetsClient } from './_lib/google-sheets.mjs';
import { createRateLimiter } from './_lib/rate-limit.mjs';
import { createMailer } from './_lib/role-mail.mjs';

let google;
export const api = createApi({
  db: () => adminDb(),
  auth: () => adminAuth(),
  appCheck: () => adminAppCheck(),
  google: () => (google = google || GoogleSheetsClient.fromEnv(sheetsCredentials())),
  limiter: createRateLimiter(),
  mailer: createMailer(),
});
