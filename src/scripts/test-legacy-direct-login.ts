/**
 * NOTARI 2.0 — Legacy Direct-Login E2E Test
 *
 * Exercises the real `/api/auth/login-challenge` route handler (not a reimplementation)
 * against a live MongoDB connection to verify:
 *  - Legacy accounts (created before EMAIL_VERIFICATION_CUTOFF) for every role sign in
 *    immediately: no registration verification screen, no login OTP challenge.
 *  - Newly registered (post-cutoff) accounts still require registration email verification
 *    and never receive a directLogin bypass.
 *  - Incorrect passwords are rejected for legacy accounts.
 *  - Suspended legacy accounts remain blocked despite the OTP exemption.
 */

import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { User } from "../models/User";
import { Otp } from "../models/Otp";
import { USER_ROLES } from "../constants/roles";
import { EMAIL_VERIFICATION_CUTOFF } from "../lib/auth/legacy-verification";
import { setEmailMockHandler } from "../lib/email/client";
import { verifyChallengeToken } from "../lib/auth/challenge-token";
import { POST as loginChallenge } from "../app/api/auth/login-challenge/route";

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
const TEST_PREFIX = "test_e2e_legacylogin_";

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

function callLoginChallenge(email: string, password: string) {
  const req = new NextRequest("http://localhost/api/auth/login-challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return loginChallenge(req);
}

async function insertRawUser(doc: Record<string, unknown>) {
  const result = await User.collection.insertOne(doc as never);
  return User.findById(result.insertedId).select("+password");
}

async function runLegacyDirectLoginTests() {
  console.log("\n================================================================================");
  console.log("🔍 NOTARI 2.0: LEGACY DIRECT-LOGIN E2E TEST (/api/auth/login-challenge)");
  console.log("================================================================================\n");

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

      const res = await callLoginChallenge(fixture.email, TEST_PASSWORD);
      const data = await res.json();

      assert(res.status === 200 && data.success === true, `${fixture.label}: login-challenge returns success`);
      assert(data.directLogin === true && typeof data.directLoginToken === "string", `${fixture.label}: directLogin bypass returned (no OTP)`);
      assert(data.requireOtp === undefined, `${fixture.label}: requireOtp NOT present in response`);
      assert(data.requireVerification === undefined, `${fixture.label}: requireVerification NOT present in response`);
      assert(data.role === fixture.role, `${fixture.label}: correct role returned for dashboard redirect`);

      const tokenCheck = verifyChallengeToken(data.directLoginToken || "");
      assert(tokenCheck.valid && tokenCheck.email === fixture.email, `${fixture.label}: directLoginToken is a valid signed token for this account`);

      const refreshed = await User.findOne({ email: fixture.email });
      assert(refreshed?.isVerified === true, `${fixture.label}: isVerified auto-set true in DB (grandfathered)`);

      const loginOtpIssued = await Otp.findOne({ email: fixture.email, purpose: "login" });
      assert(loginOtpIssued === null, `${fixture.label}: no login OTP record was created`);
    }

    console.log("\n--- 2. Newly Registered (Post-Cutoff) Account: Verification Still Enforced ---");

    setEmailMockHandler(async () => ({ success: true, id: "mock_ok", provider: "mock" }));

    const newEmail = `${TEST_PREFIX}newstudent@oauife.edu.ng`;
    await insertRawUser({
      name: "New Student",
      email: newEmail,
      password: hashedPassword,
      role: USER_ROLES.STUDENT,
      isVerified: false,
      status: "active",
      createdAt: postCutoffDate,
      updatedAt: postCutoffDate,
    });

    const newRes = await callLoginChallenge(newEmail, TEST_PASSWORD);
    const newData = await newRes.json();

    assert(newRes.status === 403 && newData.success === false, "New account: login-challenge rejects with 403");
    assert(newData.requireVerification === true, "New account: requireVerification flag returned");
    assert(newData.directLogin === undefined, "New account: directLogin bypass NEVER returned");

    const stillUnverified = await User.findOne({ email: newEmail });
    assert(stillUnverified?.isVerified === false, "New account: isVerified remains false (not auto-verified)");

    setEmailMockHandler(null);

    console.log("\n--- 3. Security Guardrails Preserved ---");

    const studentEmail = `${TEST_PREFIX}student@oauife.edu.ng`;
    const wrongPassRes = await callLoginChallenge(studentEmail, "TotallyWrongPassword!");
    const wrongPassData = await wrongPassRes.json();
    assert(wrongPassRes.status === 401 && wrongPassData.success === false, "Legacy account: incorrect password rejected (401)");
    assert(wrongPassData.directLogin === undefined, "Incorrect password: no directLogin bypass granted");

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

    const suspendedRes = await callLoginChallenge(suspendedEmail, TEST_PASSWORD);
    const suspendedData = await suspendedRes.json();
    assert(suspendedRes.status === 403 && suspendedData.success === false, "Suspended legacy account: blocked despite OTP exemption");
    assert(suspendedData.directLogin === undefined, "Suspended account: no directLogin bypass granted");

    console.log("\n--- 4. Cleanup ---");
    const deleteResult = await User.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });
    await Otp.deleteMany({ email: { $regex: `^${TEST_PREFIX}` } });
    assert(deleteResult.deletedCount > 0, `Cleaned up ${deleteResult.deletedCount} isolated test records`);

    console.log("\n================================================================================");
    console.log(`📊 LEGACY DIRECT-LOGIN E2E RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("================================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("❌ Legacy direct-login E2E test crashed:", error);
    process.exitCode = 1;
  } finally {
    setEmailMockHandler(null);
    if (isConnected) {
      await mongoose.disconnect();
      console.log("🔌 Database connection closed.");
    }
  }
}

runLegacyDirectLoginTests();
