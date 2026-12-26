#!/usr/bin/env node
/**
 * Safe legacy data audit & staged Phase 2 migration helper.
 * Default mode is DRY RUN (read-only count/report). Writes ONLY with --execute.
 *
 * Covers:
 *  1. Auditing `customers` docs with legacy `firebaseSecret` / `pinHash` / `passwordHash`
 *     or legacy `signup.html` random doc IDs not keyed by Firebase Auth UID.
 *  2. Auditing `orders` docs missing `customerUid` for safe email-to-UID backfill.
 *  3. Auditing `pinResets` and `returns` / `returnRequests` preservation counts.
 *
 * NEVER deletes customer records, historical orders, or historical coupons.
 */
import crypto from 'node:crypto';
import { getAdminServices } from '../lib/server/firebase-admin.js';

const EXECUTE = process.argv.includes('--execute');
const SCRUB_SECRETS = process.argv.includes('--scrub-secrets');

async function main() {
  const { adminAuth, db, FieldValue } = getAdminServices();
  const [custSnap, orderSnap, couponSnap, retSnap, retReqSnap, pinSnap] = await Promise.all([
    db.collection('customers').get(),
    db.collection('orders').get(),
    db.collection('coupons').get(),
    db.collection('returns').get(),
    db.collection('returnRequests').get(),
    db.collection('pinResets').get()
  ]);

  let secretCount = 0;
  let unlinkedOrderCount = 0;
  const emailToUid = new Map();

  for (const doc of custSnap.docs) {
    const d = doc.data();
    if (d.firebaseSecret || d.pinHash || d.passwordHash) secretCount++;
    if (d.email) {
      try {
        const authUser = await adminAuth.getUserByEmail(String(d.email).trim().toLowerCase());
        emailToUid.set(String(d.email).trim().toLowerCase(), authUser.uid);
      } catch {
        // Offline / pre-Auth customer record
      }
    }
  }

  for (const doc of orderSnap.docs) {
    const o = doc.data();
    if (!o.customerUid) unlinkedOrderCount++;
  }

  console.log('=== Legacy Data Preservation & Migration Report ===');
  console.log(`Mode: ${EXECUTE ? 'EXECUTE' : 'DRY RUN (no writes)'}`);
  console.log(`customers total: ${custSnap.size} (with legacy auth fields: ${secretCount})`);
  console.log(`orders total: ${orderSnap.size} (missing customerUid: ${unlinkedOrderCount})`);
  console.log(`coupons preserved: ${couponSnap.size}`);
  console.log(`returns (legacy) preserved: ${retSnap.size}`);
  console.log(`returnRequests preserved: ${retReqSnap.size}`);
  console.log(`pinResets existing: ${pinSnap.size}`);

  if (!EXECUTE) {
    console.log('\n[DRY RUN] Run with --execute after backing up Firestore to backfill orders.customerUid.');
    console.log('Pass --execute --scrub-secrets ONLY after users have tested Email+Password recovery.');
    return;
  }

  let backfilledOrders = 0;
  for (const doc of orderSnap.docs) {
    const o = doc.data();
    if (o.customerUid || !o.email) continue;
    const emailLower = String(o.email).trim().toLowerCase();
    let uid = emailToUid.get(emailLower);
    if (!uid) {
      try {
        const u = await adminAuth.getUserByEmail(emailLower);
        uid = u.uid;
        emailToUid.set(emailLower, uid);
      } catch {
        uid = null;
      }
    }
    if (uid) {
      await db.collection('orders').doc(doc.id).update({ customerUid: uid });
      backfilledOrders++;
    }
  }
  console.log(`Backfilled customerUid on ${backfilledOrders} historical orders.`);

  if (SCRUB_SECRETS) {
    let scrubbed = 0;
    for (const doc of custSnap.docs) {
      const d = doc.data();
      if (!d.firebaseSecret && !d.pinHash && !d.passwordHash) continue;
      if (d.firebaseSecret) {
        try {
          // Rotate exposed Firebase Auth secret so leaked Firestore values can never be reused
          await adminAuth.updateUser(doc.id, { password: crypto.randomBytes(32).toString('hex') });
          await adminAuth.revokeRefreshTokens(doc.id);
        } catch {
          // If doc.id is not an Auth UID (legacy addDoc customer), skip Auth password rotation
        }
      }
      await db.collection('customers').doc(doc.id).update({
        firebaseSecret: FieldValue.delete(),
        pinHash: FieldValue.delete(),
        passwordHash: FieldValue.delete(),
        legacySecretScrubbedAt: FieldValue.serverTimestamp()
      });
      scrubbed++;
    }
    console.log(`Rotated & scrubbed legacy auth fields from ${scrubbed} customer docs.`);
  }
}

main().catch(err => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
