#!/usr/bin/env node
/**
 * Safe one-time Firebase Custom Claim provisioning utility for House of Ansh.
 *
 * Defaults to DRY RUN (read-only inspection). Requires BOTH:
 *   --confirm-email=House.of.ansh01@gmail.com
 *   --execute
 * plus valid Firebase Admin credentials in environment variables.
 *
 * NEVER run in browser code or expose publicly.
 */
import { getAdminServices } from '../lib/server/firebase-admin.js';

const INTENDED_ADMIN_EMAIL = (
  process.env.ADMIN_BOOTSTRAP_EMAIL || 'House.of.ansh01@gmail.com'
).toLowerCase();

function parseArgs(argv) {
  const out = { execute: false, confirmEmail: '' };
  for (const arg of argv.slice(2)) {
    if (arg === '--execute') out.execute = true;
    if (arg.startsWith('--confirm-email=')) {
      out.confirmEmail = arg.slice('--confirm-email='.length).trim().toLowerCase();
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.execute && args.confirmEmail !== INTENDED_ADMIN_EMAIL) {
    console.error(
      `Refusing to execute: --confirm-email must match intended admin (${INTENDED_ADMIN_EMAIL}).`
    );
    process.exit(1);
  }

  const { adminAuth, db, FieldValue } = getAdminServices();

  console.log(`Inspecting Firebase Auth account for: ${INTENDED_ADMIN_EMAIL}`);
  const user = await adminAuth.getUserByEmail(INTENDED_ADMIN_EMAIL);
  console.log(`Found Auth UID: ${user.uid}`);
  console.log(`Email verified: ${user.emailVerified}`);
  console.log(`Existing customClaims:`, JSON.stringify(user.customClaims || {}));

  if (!args.execute) {
    console.log(
      '\n[DRY RUN] No custom claims modified. Re-run with --confirm-email=House.of.ansh01@gmail.com --execute after owner approval.'
    );
    return;
  }

  if (!user.emailVerified) {
    console.warn('WARNING: User email is not yet marked emailVerified in Firebase Auth.');
  }

  const nextClaims = { ...(user.customClaims || {}), admin: true };
  await adminAuth.setCustomUserClaims(user.uid, nextClaims);
  await adminAuth.revokeRefreshTokens(user.uid);
  await db.collection('adminAuditLogs').add({
    action: 'ADMIN_CLAIM_PROVISIONED',
    targetType: 'auth_user',
    targetId: user.uid,
    adminUid: user.uid,
    adminEmail: user.email || INTENDED_ADMIN_EMAIL,
    summary: { adminClaimSet: true },
    timestamp: FieldValue.serverTimestamp(),
    timestampIso: new Date().toISOString()
  });

  console.log('Custom claim { admin: true } assigned and refresh tokens revoked.');
  console.log('The administrator must sign out and sign back in to receive the new claim.');
}

main().catch(err => {
  console.error('Provisioning failed:', err.message);
  process.exit(1);
});
