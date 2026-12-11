/**
 * NOTARI 2.0 — Direct Login E2E Test (No OTP Challenge)
 *
 * Exercises `authenticateWithPassword` from `@/lib/auth/auth` directly — the exact
 * function the Credentials provider's authorize() calls — against a live MongoDB
 * connection to verify:
 *  - Legacy accounts (created before EMAIL_VERIFICATION_CUTOFF) for every role sign in
 *    immediately: no registration verification, no login OTP challenge whatsoever.
 *  - A newly registered account that has completed registration email verification
 *    also logs in directly with email + password (no login OTP).
 *  - A newly registered account whose email was never verified ALSO signs in directly
 *    (email verification is not currently required), with isVerified left false and
 *    no verification code or email issued.
 *  - Signing in never modifies an account's verification state.
 *  - Incorrect passwords are rejected.
 *  - Suspended accounts remain blocked despite the OTP exemption.
 */

import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { User } from "../models/User";
import { Otp } from "../models/Otp";
import { USER_ROLES, LOGIN_PORTALS } from "../constants/roles";
import { EMAIL_VERIFICATION_CUTOFF } from "../lib/auth/legacy-verification";
import { setEmailMockHandler } from "../lib/email/client";
import { authenticateWithPassword, AccountSuspendedError } from "../lib/auth/auth";
import { checkTestDatabase } from "./lib/test-db-guard";
import { CredentialsSignin } from "next-auth";

function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, "utf-8").split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIndex = trimmed.indexOf("=");
      if (eqIndex > 0) {
        const key = trimmed.slice(0, eqIndex).trim();
        let val = trimmed.slice(eqIndex + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadLocalEnv();

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017/notari_oau";
const TEST_PASSWORD = "ValidPassword2026!";
const TEST_PREFIX = "test_e2e_directlogin_";

let passed = 0;
let failed = 0;

function assert(condition: unknown, testName: string, detail?: string) {
  if (Boolean(condition)) {
    console.log(`  ✅ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${testName}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

async function insertRawUser(doc: Record<string, unknown>) {
  const result = await User.collection.insertOne(doc as never);
  return result.insertedId;
}

async function runDirectLoginTests() {
  console.log("\n================================================================================");
  console.log("🔍 NOTARI 2.0: DIRECT LOGIN E2E TEST (authenticateWithPassword, no OTP)");
  console.log("================================================================================\n");

  const dbProblem = checkTestDatabase(MONGODB_URI);
  if (dbProblem) {
    console.error(`Refusing to run: ${dbProblem}`);
    process.exitCode = 1;
    return;
  }

  let isConnected = false;
  try {
    await mongoose.connect(MONGODB_URI, { bufferCommands: false, serverSelectionTimeoutMS: 3000 });
    isConnected = true;
    console.log("✅ Live MongoDB connection established.\n");
  } catch (err) {
    console.log("⚠️  Could not connect to MongoDB at configured URI:");
    console.log(`   ${(err as Error).message}\n`);
    console.log("Set MONGODB_URI in .env.local and re-run: npx tsx src/scripts/test-legacy-direct-login.ts");
    return;
  }

  const hashedPassword = await bcrypt.hash(TEST_PASSWORD, 10);
  const preCutoffDate = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() - 30 * 24 * 60 * 60 * 1000);
  const postCutoffDate = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() + 60 * 60 * 1000);

  try {
    await User.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });
    await Otp.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });

    console.log("--- 1. Legacy Accounts Across Every Role: Direct Login (No OTP) ---");

    const roleFixtures: Array<{ label: string; email: string; role: string; extra?: Record<string, unknown> }> = [
      { label: "Legacy Student", email: `${TEST_PREFIX}student@oauife.edu.ng`, role: USER_ROLES.STUDENT },
      {
        label: "Legacy Organizer",
        email: `${TEST_PREFIX}organizer@oauife.edu.ng`,
        role: USER_ROLES.ORGANIZER,
        extra: { isOrganizer: true },
      },
      { label: "Legacy Admin", email: `${TEST_PREFIX}admin@oauife.edu.ng`, role: USER_ROLES.ADMIN },
    ];

    for (const fixture of roleFixtures) {
      await insertRawUser({
        name: fixture.label,
        email: fixture.email,
        password: hashedPassword,
        role: fixture.role,
        isVerified: false, // deliberately unverified pre-migration state
        status: "active",
        createdAt: preCutoffDate,
        updatedAt: preCutoffDate,
        ...fixture.extra,
      });

      const portal = fixture.role === USER_ROLES.ADMIN ? LOGIN_PORTALS.ADMIN : LOGIN_PORTALS.MEMBER;
      const sessionUser = await authenticateWithPassword(fixture.email, TEST_PASSWORD, undefined, portal);
      assert(sessionUser !== null && sessionUser.role === fixture.role, `${fixture.label}: direct login succeeds with correct role`);

      const refreshed = await User.findOne({ email: fixture.email });
      assert(refreshed?.isVerified === false, `${fixture.label}: login does not modify the stored verification state`);

      const loginOtpIssued = await Otp.findOne({ email: fixture.email, purpose: "login" });
      assert(loginOtpIssued === null, `${fixture.label}: no login OTP record was ever created`);
    }

    console.log("\n--- 2. Newly Registered + Already-Verified Account: Direct Login (No OTP) ---");

    const verifiedNewEmail = `${TEST_PREFIX}verifiednew@oauife.edu.ng`;
    await insertRawUser({
      name: "Verified New Student",
      email: verifiedNewEmail,
      password: hashedPassword,
      role: USER_ROLES.STUDENT,
      isVerified: true, // completed registration email verification previously
      emailVerifiedAt: postCutoffDate,
      status: "active",
      createdAt: postCutoffDate,
      updatedAt: postCutoffDate,
    });

    const verifiedSessionUser = await authenticateWithPassword(verifiedNewEmail, TEST_PASSWORD);
    assert(verifiedSessionUser !== null && verifiedSessionUser.role === USER_ROLES.STUDENT, "Verified post-cutoff account: direct login succeeds (no OTP)");

    const verifiedLoginOtp = await Otp.findOne({ email: verifiedNewEmail, purpose: "login" });
    assert(verifiedLoginOtp === null, "Verified post-cutoff account: no login OTP record was ever created");

    console.log("\n--- 3. Newly Registered, Unverified Account: Signs In (Verification Not Required) ---");

    let emailsSent = 0;
    setEmailMockHandler(async () => {
      emailsSent++;
      return { success: true, id: "mock_ok", provider: "mock" };
    });

    const unverifiedNewEmail = `${TEST_PREFIX}unverifiednew@oauife.edu.ng`;
    await insertRawUser({
      name: "Unverified New Student",
      email: unverifiedNewEmail,
      password: hashedPassword,
      role: USER_ROLES.STUDENT,
      isVerified: false,
      status: "active",
      createdAt: postCutoffDate,
      updatedAt: postCutoffDate,
    });

    const unverifiedSession = await authenticateWithPassword(unverifiedNewEmail, TEST_PASSWORD);
    assert(unverifiedSession?.role === USER_ROLES.STUDENT, "Unverified new account: signs in directly with email + password");

    const stillUnverified = await User.findOne({ email: unverifiedNewEmail });
    assert(stillUnverified?.isVerified === false, "Unverified new account: isVerified stays false (never falsely marked verified)");

    const freshRegOtp = await Otp.findOne({ email: unverifiedNewEmail });
    assert(freshRegOtp === null, "Unverified new account: no verification code was created");
    assert(emailsSent === 0, "Unverified new account: no email was sent during sign-in");

    setEmailMockHandler(null);

    console.log("\n--- 4. Security Guardrails Preserved ---");

    const studentEmail = `${TEST_PREFIX}student@oauife.edu.ng`;
    let wrongPassError: unknown = null;
    try {
      await authenticateWithPassword(studentEmail, "TotallyWrongPassword!");
    } catch (err) {
      wrongPassError = err;
    }
    assert(
      wrongPassError instanceof CredentialsSignin && !(wrongPassError instanceof AccountSuspendedError),
      "Legacy account: incorrect password rejected with generic CredentialsSignin"
    );

    const suspendedEmail = `${TEST_PREFIX}suspended@oauife.edu.ng`;
    await insertRawUser({
      name: "Suspended Legacy Student",
      email: suspendedEmail,
      password: hashedPassword,
      role: USER_ROLES.STUDENT,
      isVerified: true,
      status: "suspended",
      createdAt: preCutoffDate,
      updatedAt: preCutoffDate,
    });

    let suspendedError: unknown = null;
    try {
      await authenticateWithPassword(suspendedEmail, TEST_PASSWORD);
    } catch (err) {
      suspendedError = err;
    }
    assert(suspendedError instanceof AccountSuspendedError, "Suspended legacy account: blocked with AccountSuspendedError despite OTP exemption");

    console.log("\n--- 5. Cleanup ---");
    const deleteResult = await User.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });
    await Otp.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });
    assert(deleteResult.deletedCount > 0, `Cleaned up ${deleteResult.deletedCount} isolated test records`);

    console.log("\n================================================================================");
    console.log(`📊 DIRECT LOGIN E2E RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("================================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("❌ Direct login E2E test crashed:", error);
    process.exitCode = 1;
  } finally {
    setEmailMockHandler(null);
    if (isConnected) {
      await mongoose.disconnect();
      console.log("🔌 Database connection closed.");
    }
  }
}

runDirectLoginTests();
