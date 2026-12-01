/**
 * NOTARI 2.0 — Idempotent Legacy Account Verification Migration
 *
 * Marks accounts created prior to EMAIL_VERIFICATION_CUTOFF (2026-11-26T00:00:00.000Z)
 * as `isVerified: true` while preserving all existing roles, permissions, passwords,
 * event history, and tickets. Never modifies accounts created on or after the cutoff.
 */

import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { EMAIL_VERIFICATION_CUTOFF } from "@/lib/auth/legacy-verification";

async function migrateLegacyAccounts() {
  await connectToDatabase();

  const filter = {
    createdAt: { $lt: EMAIL_VERIFICATION_CUTOFF },
    isVerified: { $ne: true },
  };

  const pendingCount = await User.countDocuments(filter);
  console.log(`🔍 Found ${pendingCount} legacy account(s) created before ${EMAIL_VERIFICATION_CUTOFF.toISOString()} requiring isVerified=true.`);

  if (pendingCount === 0) {
    console.log("✅ No legacy accounts require migration. Database is already up to date.");
    process.exit(0);
  }

  const result = await User.updateMany(filter, {
    $set: { isVerified: true },
  });

  console.log(`✅ Migration complete: ${result.modifiedCount} legacy account(s) marked isVerified=true.`);
  process.exit(0);
}

migrateLegacyAccounts().catch((err) => {
  console.error("❌ Legacy account migration failed:", err);
  process.exit(1);
});
