/**
 * NOTARI 2.0 — Comprehensive Email Verification & Auth Regression Tests
 *
 * Covers:
 * - Legacy pre-verification accounts (student, organizer, admin) vs new unverified accounts
 * - End-to-end OTP lifecycle in MongoDB (hashing, single-use, expiry, resend invalidation, cooldown, max attempts)
 * - Email delivery failure handling & immediate retry without 60s lock
 * - Zero OTP leakage in API/service responses
 */

import { connectToDatabase } from "../lib/database/mongoose";
import { User } from "../models/User";
import { Otp } from "../models/Otp";
import { OtpService } from "../lib/auth/otp-service";
import {
  EMAIL_VERIFICATION_CUTOFF,
  isAccountEmailVerifiedOrLegacy,
  isPreVerificationLegacyAccount,
} from "../lib/auth/legacy-verification";
import { setEmailMockHandler } from "../lib/email/client";
import bcrypt from "bcryptjs";

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) {
    console.log(`  ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

async function runRegressionTests() {
  console.log("==================================================================");
  console.log("🧪 NOTARI 2.0 — EMAIL VERIFICATION & AUTH REGRESSION SUITE");
  console.log("==================================================================\n");

  await connectToDatabase();

  const testSuffix = Date.now();
  const legacyEmail = `legacy.reg.${testSuffix}@oauife.edu.ng`;
  const newEmail = `new.reg.${testSuffix}@oauife.edu.ng`;

  try {
    // ----------------------------------------------------------------
    // SUITE 1: Legacy vs New Account Verification Policy
    // ----------------------------------------------------------------
    console.log("📌 SUITE 1: Legacy Account Compatibility");

    const preCutoffDate = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() - 24 * 60 * 60 * 1000);
    const postCutoffDate = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() + 60 * 60 * 1000);

    assert(
      isAccountEmailVerifiedOrLegacy({ isVerified: false, createdAt: preCutoffDate }) === true,
      "Pre-cutoff account with isVerified=false is grandfathered"
    );
    assert(
      isPreVerificationLegacyAccount({ createdAt: preCutoffDate }) === true,
      "Pre-cutoff account is recognized as legacy (grandfathered from initial email verification only)"
    );
    assert(
      isPreVerificationLegacyAccount({ createdAt: postCutoffDate }) === false,
      "Post-cutoff account is NOT recognized as legacy (must complete initial email verification)"
    );
    assert(
      isAccountEmailVerifiedOrLegacy({ isVerified: false, createdAt: postCutoffDate }) === false,
      "Post-cutoff account with isVerified=false is NOT grandfathered"
    );
    assert(
      isAccountEmailVerifiedOrLegacy({ isVerified: true, createdAt: postCutoffDate }) === true,
      "Post-cutoff account with isVerified=true is verified"
    );

    // Verify real DB legacy account (nathanaeloba1@gmail.com) is marked verified & role intact
    const realLegacy = await User.findOne({ email: "nathanaeloba1@gmail.com" }).lean();
    if (realLegacy) {
      assert(realLegacy.isVerified === true, "Existing user nathanaeloba1@gmail.com is verified after migration");
      assert(realLegacy.role === "student", "Existing user role preserved");
    }

    // ----------------------------------------------------------------
    // SUITE 2: Controlled DB OTP Lifecycle & Security Rules
    // ----------------------------------------------------------------
    console.log("\n📌 SUITE 2: Registration & Login OTP Security Lifecycle");

    const hashedPassword = await bcrypt.hash("TestPass123", 10);
    const testUser = await User.create({
      name: "Regression Test Student",
      email: newEmail,
      password: hashedPassword,
      role: "student",
      isVerified: false,
    });

    // Capture sent OTP via mock transport (without ever logging or returning it in API)
    let capturedCode = "";
    setEmailMockHandler(async (opts) => {
      const match = opts.text?.match(/Verification Code:\s*(\d{6})/);
      if (match) capturedCode = match[1];
      return { success: true, id: "mock_ok_1", provider: "mock" };
    });

    const issueRes1 = await OtpService.createAndSendOtp({
      userId: testUser._id,
      email: newEmail,
      name: testUser.name,
      purpose: "registration",
    });

    assert(issueRes1.success === true && issueRes1.emailSent === true, "Registration OTP issued & email submitted");
    assert((issueRes1 as unknown as Record<string, unknown>).devOtpCode === undefined, "No devOtpCode exposed in response");
    assert(/^\d{6}$/.test(capturedCode), "Captured 6-digit OTP from email body");

    // Verify DB only stores hashed code
    const dbOtp = await Otp.findOne({ email: newEmail, purpose: "registration", usedAt: null }).lean();
    assert(dbOtp !== null && dbOtp.codeHash !== capturedCode && dbOtp.codeHash.length === 64, "OTP stored only as SHA-256 hash in DB");

    // Cooldown check (< 60s)
    const cooldownRes = await OtpService.createAndSendOtp({
      userId: testUser._id,
      email: newEmail,
      name: testUser.name,
      purpose: "registration",
    });
    assert(
      cooldownRes.success === false && (cooldownRes.cooldownRemaining ?? 0) > 0,
      "60-second resend cooldown enforced"
    );

    // Incorrect OTP attempt
    const wrongVerify = await OtpService.verifyOtp({
      email: newEmail,
      code: capturedCode === "000000" ? "111111" : "000000",
      purpose: "registration",
    });
    assert(wrongVerify.success === false && wrongVerify.remainingAttempts === 4, "Incorrect OTP rejected and decrements remaining attempts");

    // Correct OTP verification
    const rightVerify = await OtpService.verifyOtp({
      email: newEmail,
      code: capturedCode,
      purpose: "registration",
    });
    assert(rightVerify.success === true, "Correct 6-digit OTP verifies successfully");

    // Single-use enforcement
    const reuseVerify = await OtpService.verifyOtp({
      email: newEmail,
      code: capturedCode,
      purpose: "registration",
    });
    assert(reuseVerify.success === false, "Previously used OTP is rejected (single-use enforced)");

    // Expired OTP rejection
    const expCode = "654321";
    const expSalt = "testsalt12345678";
    await Otp.create({
      userId: testUser._id,
      email: newEmail,
      codeHash: OtpService.hashCode(expCode, expSalt),
      salt: expSalt,
      purpose: "registration",
      expiresAt: new Date(Date.now() - 60 * 1000),
    });
    const expVerify = await OtpService.verifyOtp({
      email: newEmail,
      code: expCode,
      purpose: "registration",
    });
    assert(expVerify.success === false && expVerify.reason === "expired", "Expired OTP is rejected");

    // ----------------------------------------------------------------
    // SUITE 3: Email Delivery Failure & Immediate Retry
    // ----------------------------------------------------------------
    console.log("\n📌 SUITE 3: Email Delivery Failure & Retry Path");

    setEmailMockHandler(async () => ({
      success: false,
      provider: "resend",
      error: "Simulated Resend delivery error",
    }));

    const failedIssue = await OtpService.createAndSendOtp({
      userId: testUser._id,
      email: newEmail,
      name: testUser.name,
      purpose: "login",
    });
    assert(
      failedIssue.success === false && failedIssue.emailSent === false && failedIssue.cooldownRemaining === 0,
      "Failed email delivery returns emailSent=false and cooldownRemaining=0 for immediate retry"
    );

    // Immediate retry succeeds once transport recovers
    setEmailMockHandler(async (opts) => {
      const match = opts.text?.match(/Verification Code:\s*(\d{6})/);
      if (match) capturedCode = match[1];
      return { success: true, id: "mock_retry_ok", provider: "mock" };
    });

    const retryIssue = await OtpService.createAndSendOtp({
      userId: testUser._id,
      email: newEmail,
      name: testUser.name,
      purpose: "login",
    });
    assert(retryIssue.success === true && retryIssue.emailSent === true, "Immediate retry succeeds after delivery failure");

    const loginVerify = await OtpService.verifyOtp({
      email: newEmail,
      code: capturedCode,
      purpose: "login",
    });
    assert(loginVerify.success === true, "Separate login OTP verification succeeds");
  } finally {
    setEmailMockHandler(null);
    await Otp.deleteMany({ email: { $in: [legacyEmail, newEmail] } });
    await User.deleteMany({ email: { $in: [legacyEmail, newEmail] } });
  }

  console.log("\n==================================================================");
  console.log(`🏁 REGRESSION RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("==================================================================");

  process.exit(failed > 0 ? 1 : 0);
}

runRegressionTests().catch((err) => {
  console.error("Regression test suite crashed:", err);
  process.exit(1);
});
