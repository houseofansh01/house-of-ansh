/**
 * Lazy Firebase Admin SDK initializer for Vercel Serverless Functions.
 * Never prints secrets in logs or errors and supports injected mocks for unit tests.
 */
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

function parseServiceAccountFromEnv() {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed.private_key && typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
        throw new Error('Incomplete FIREBASE_SERVICE_ACCOUNT_JSON fields.');
      }
      return parsed;
    } catch (e) {
      const err = new Error('Invalid FIREBASE_SERVICE_ACCOUNT_JSON configuration.');
      err.statusCode = 500;
      err.code = 'FIREBASE_CONFIG_INVALID';
      throw err;
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID || 'house-of-ansh';
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (clientEmail && privateKey) {
    return {
      project_id: projectId,
      client_email: clientEmail.trim(),
      private_key: privateKey.replace(/\\n/g, '\n')
    };
  }

  const err = new Error(
    'Server Firebase Admin credentials are not configured in environment variables.'
  );
  err.statusCode = 503;
  err.code = 'FIREBASE_ADMIN_UNCONFIGURED';
  throw err;
}

/**
 * Return `{ adminAuth, db, FieldValue }` using either test overrides or singleton Admin App.
 */
export function getAdminServices(overrides = null) {
  if (overrides?.db && overrides?.adminAuth) {
    return {
      adminAuth: overrides.adminAuth,
      db: overrides.db,
      FieldValue: overrides.FieldValue || FieldValue
    };
  }

  const serviceAccount = parseServiceAccountFromEnv();
  const app = getApps().length
    ? getApps()[0]
    : initializeApp({
        credential: cert(serviceAccount),
        projectId: serviceAccount.project_id
      });

  return {
    adminAuth: overrides?.adminAuth || getAuth(app),
    db: overrides?.db || getFirestore(app),
    FieldValue: overrides?.FieldValue || FieldValue
  };
}
