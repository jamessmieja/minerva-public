// Minerva · Firebase Admin setup (server only)
//
// Credentials come from environment variables set in Vercel (never committed):
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
// The same service account reads Google Sheets, so share the HOA spreadsheet
// with FIREBASE_CLIENT_EMAIL as a Viewer. Under the emulators (tests), no
// credentials are needed and nothing reaches a real project.
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getAppCheck } from 'firebase-admin/app-check';

export function adminApp(env = process.env) {
  if (getApps().length) return getApps()[0];
  if (env.FIRESTORE_EMULATOR_HOST) return initializeApp({ projectId: env.FIREBASE_PROJECT_ID || 'demo-minerva' });
  const privateKey = String(env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !privateKey.includes('PRIVATE KEY')) {
    throw new Error('Server is not configured: set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.');
  }
  return initializeApp({ credential: cert({ projectId: env.FIREBASE_PROJECT_ID, clientEmail: env.FIREBASE_CLIENT_EMAIL, privateKey }), projectId: env.FIREBASE_PROJECT_ID });
}

export const adminDb = () => getFirestore(adminApp());
export const adminAuth = () => getAuth(adminApp());
export const adminAppCheck = () => getAppCheck(adminApp());

// Sheets access reuses the Firebase service account unless a separate one is configured.
export function sheetsCredentials(env = process.env) {
  return {
    GOOGLE_SERVICE_ACCOUNT_EMAIL: env.GOOGLE_SERVICE_ACCOUNT_EMAIL || env.FIREBASE_CLIENT_EMAIL,
    GOOGLE_PRIVATE_KEY: env.GOOGLE_PRIVATE_KEY || env.FIREBASE_PRIVATE_KEY,
  };
}
