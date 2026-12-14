/**
 * NOTARI 2.0 — Registration without mandatory email verification
 *
 * Part A runs without a database (validation, retired endpoints, frontend wiring).
 * Part B needs an ISOLATED test database (see ./lib/test-db-guard.ts).
 *
 * Two modes, so the database tests can never be skipped silently:
 *   npm run test:registration         Part A + Part B. Part B is required:
 *                                     the run FAILS if it cannot run.
 *     $env:MONGODB_URI = "mongodb://127.0.0.1:27017/notari_test"
 *   npm run test:registration:no-db   (or --no-db) Part A only, on purpose.
 *                                     Database behaviour is NOT verified.
 *
 * Calls the real route handlers (register, forgot-password, reset-password,
 * retired verification endpoints) and the real credentials login function.
 * Outgoing email is captured in memory by the email client's test hook.
 * This script never loads .env.local.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { setEmailMockHandler, SendEmailOptions } from "../lib/email/client";
import { REGISTRATION_SUCCESS_MESSAGE, REGISTRATION_RATE_LIMIT } from "../lib/auth/registration-policy";
import { USER_ROLES, LOGIN_PORTALS, dashboardPathForRole } from "../constants/roles";
import { checkTestDatabase, checkTestEnvironment, connectTestDatabase } from "./lib/test-db-guard";
import { POST as registerPOST } from "../app/api/auth/register/route";
import { POST as resendOtpPOST } from "../app/api/auth/resend-otp/route";
import { POST as verifyOtpPOST } from "../app/api/auth/verify-registration-otp/route";
import { POST as updatePendingEmailPOST } from "../app/api/auth/update-pending-email/route";

const PREFIX = "test_regnov_";
const mail = (local: string) => `${PREFIX}${local}@oauife.edu.ng`;
const STRONG_PW = "Campus2026Strong";

let passed = 0;
let failed = 0;
function assert(cond: unknown, name: string, detail?: string) {
  if (cond) {
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

const outbox: SendEmailOptions[] = [];
let ipCounter = 0;
const usedIps = new Set<string>();
const freshIp = () => `203.0.113.${(ipCounter++ % 250) + 1}`;

function jsonRequest(url: string, body: unknown, ip = freshIp()) {
  usedIps.add(ip);
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

async function call(handler: (req: NextRequest) => Promise<Response>, url: string, body: unknown, ip?: string) {
  const res = await handler(jsonRequest(url, body, ip));
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

const register = (body: unknown, ip?: string) => call(registerPOST, "/api/auth/register", body, ip);

// Quiet the expected validation-error logging from handleApiError.
const originalConsoleError = console.error;
function muteApiErrors() {
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("[API_ERROR]")) return;
    originalConsoleError(...args);
  };
}

async function partA() {
  console.log("\n--- A1. Input validation (no database needed) ---");
  const invalidEmail = await register({ name: "Ada Student", email: "not-an-email", password: STRONG_PW });
  assert(invalidEmail.status === 422, "Invalid email rejected", `status ${invalidEmail.status}`);
  const weak = await register({ name: "Ada Student", email: mail("weak"), password: "password" });
  assert(weak.status === 422, "Weak password rejected (existing rules: 8+ chars, uppercase, number)", `status ${weak.status}`);
  const missing = await register({ email: mail("noname"), password: STRONG_PW });
  assert(missing.status === 422, "Missing full name rejected", `status ${missing.status}`);
  const asAdmin = await register({ name: "Eve Admin", email: mail("eveadmin"), password: STRONG_PW, role: USER_ROLES.ADMIN });
  assert(asAdmin.status === 422, "Self-registration as Admin rejected", `status ${asAdmin.status}`);
  const asSuper = await register({ name: "Eve Super", email: mail("evesuper"), password: STRONG_PW, role: USER_ROLES.SUPERADMIN });
  assert(asSuper.status === 422, "Self-registration as Superadmin rejected", `status ${asSuper.status}`);
  const asOrganizer = await register({ name: "Eve Org", email: mail("eveorg"), password: STRONG_PW, role: USER_ROLES.ORGANIZER });
  assert(asOrganizer.status === 422, "Self-registration directly as Organizer rejected (approval still required)", `status ${asOrganizer.status}`);
  assert(outbox.length === 0, "No email sent by any rejected registration");

  console.log("\n--- A2. Retired verification endpoints ---");
  for (const [name, handler] of [
    ["resend-otp", resendOtpPOST],
    ["verify-registration-otp", verifyOtpPOST],
    ["update-pending-email", updatePendingEmailPOST],
  ] as const) {
    const res = await (handler as () => Promise<Response>)();
    assert(res.status === 410, `/api/auth/${name} answers 410 Gone without side effects`);
  }
  assert(outbox.length === 0, "Retired endpoints send no email");

  console.log("\n--- A3. Frontend no longer uses the verification flow ---");
  const root = path.resolve(process.cwd(), "src");
  const registerPage = fs.readFileSync(path.join(root, "app/(auth)/register/page.tsx"), "utf-8");
  const loginForm = fs.readFileSync(path.join(root, "components/auth/portal-login-form.tsx"), "utf-8");
  const verifyPage = fs.readFileSync(path.join(root, "app/(auth)/verify-email/page.tsx"), "utf-8");
  const verificationCalls = /resend-otp|verify-registration-otp|update-pending-email|\/verify-email|pendingVerificationToken/;
  assert(!verificationCalls.test(registerPage), "Registration page makes no verification calls or redirects");
  assert(!/EmailNotVerified|\/verify-email/.test(loginForm), "Login form has no verification redirect");
  assert(!/fetch\(/.test(verifyPage), "Old /verify-email page is a static notice (calls no APIs)");
  assert(registerPage.includes("Continue to sign in"), "Registration success view links to sign-in");
}

async function partB() {
  const { User } = await import("../models/User");
  const { Otp } = await import("../models/Otp");
  const { OrganizerProfile } = await import("../models/OrganizerProfile");
  const { OrganizerApplication } = await import("../models/OrganizerApplication");
  const { RateLimitBucket } = await import("../models/RateLimitBucket");
  const { authenticateWithPassword, AccountSuspendedError, WrongPortalError } = await import("../lib/auth/auth");
  const { authConfig } = await import("../lib/auth/auth.config");
  const { EMAIL_VERIFICATION_CUTOFF } = await import("../lib/auth/legacy-verification");
  const { POST: forgotPOST } = await import("../app/api/auth/forgot-password/route");
  const { POST: resetPOST } = await import("../app/api/auth/reset-password/route");

  type AuthorizedFn = (params: unknown) => unknown;
  const authorized = authConfig.callbacks!.authorized as unknown as AuthorizedFn;
  const route = (p: string, role: string, isOrganizer = false) => {
    const r = authorized({ auth: { user: { role, isOrganizer } }, request: { nextUrl: new URL(`http://n.test${p}`) } });
    return r instanceof Response ? `redirect:${new URL(r.headers.get("location") || "").pathname}` : r === true ? "allow" : "deny";
  };

  const TEST = { email: { $regex: `^${PREFIX}`, $options: "i" } };
  await connectTestDatabase({ bufferCommands: false, serverSelectionTimeoutMS: 5000 });
  await Promise.all([User.init(), RateLimitBucket.init()]);
  await User.deleteMany(TEST);
  // Only this script's own rate-limit buckets (keys are SHA-256 of "register:<ip>").
  const ourBuckets = () => ({
    key: { $in: [...usedIps, "198.51.100.77", "198.51.100.78"].map((ip) => crypto.createHash("sha256").update(`register:${ip}`).digest("hex")) },
  });
  await RateLimitBucket.deleteMany(ourBuckets());
  const nonTest = async () =>
    JSON.stringify(
      (await User.find({ email: { $not: new RegExp(`^${PREFIX}`, "i") } }).select("+password").sort({ _id: 1 }).lean()).map((u) => [
        String(u._id), u.email, u.role, u.status, u.isVerified, u.password, String(u.updatedAt),
      ])
    );
  const before = await nonTest();

  try {
    console.log("\n--- B1. Student registration without email delivery ---");
    const STUDENT = mail("student");
    const reg = await register({ name: "Ada Student", email: STUDENT.toUpperCase(), password: STRONG_PW, matricNumber: "CSC/2026/901" });
    assert(reg.status === 201 && reg.json.message === REGISTRATION_SUCCESS_MESSAGE, "Student account created with the success message", `status ${reg.status}`);
    const doc = await User.findOne({ email: STUDENT }).select("+password").lean();
    assert(doc?.role === USER_ROLES.STUDENT && doc?.isOrganizer === false, "Role is student, no organizer access");
    assert(doc?.status === "active", "Account is active immediately");
    assert(doc?.isVerified === false && !doc?.emailVerifiedAt, "Email is recorded as NOT verified (no false claim)");
    assert(Boolean(doc?.password?.startsWith("$2")) && doc?.password !== STRONG_PW, "Password stored as a bcrypt hash");
    assert(outbox.length === 0, "No email sent during registration");
    assert((await Otp.countDocuments({ email: STUDENT })) === 0, "No verification code created");

    console.log("\n--- B2. Immediate sign-in and dashboard ---");
    const session = await authenticateWithPassword(STUDENT, STRONG_PW, undefined, LOGIN_PORTALS.MEMBER);
    assert(session.role === USER_ROLES.STUDENT, "Signs in immediately on /login with email + password");
    assert(dashboardPathForRole(session.role, session.isOrganizer) === "/student", "Redirected to /student (from database role)");
    assert(route("/login", USER_ROLES.STUDENT) === "redirect:/student", "Signed-in student visiting /login is sent to /student");
    assert((await errorOf(() => authenticateWithPassword(STUDENT, STRONG_PW, undefined, LOGIN_PORTALS.ADMIN))) instanceof WrongPortalError, "New account refused on /login/admin");
    assert((await errorOf(() => authenticateWithPassword(STUDENT, STRONG_PW, undefined, LOGIN_PORTALS.SUPERADMIN))) instanceof WrongPortalError, "New account refused on /login/superadmin");
    assert((await User.findOne({ email: STUDENT }).lean())?.isVerified === false, "Sign-in does not mark the email verified");
    assert(outbox.length === 0 && (await Otp.countDocuments({ email: STUDENT })) === 0, "Sign-in sends no email and creates no code");

    console.log("\n--- B3. Organizer-tab registration keeps approval rules ---");
    const ORG = mail("organizer");
    const orgReg = await register({ name: "Tunde Rep (OAU Tech Club)", email: ORG, password: STRONG_PW });
    assert(orgReg.status === 201, "Organizer representative account created");
    const orgDoc = await User.findOne({ email: ORG }).lean();
    assert(orgDoc?.role === USER_ROLES.STUDENT && orgDoc?.isOrganizer === false, "Created as student; organizer access NOT granted");
    assert(
      (await OrganizerProfile.countDocuments({ userId: orgDoc!._id })) === 0 &&
        (await OrganizerApplication.countDocuments({ userId: orgDoc!._id })) === 0,
      "No organizer profile or approval created automatically"
    );
    assert(route("/organizer", USER_ROLES.STUDENT) === "redirect:/student", "Unapproved organizer cannot open /organizer");
    const orgSession = await authenticateWithPassword(ORG, STRONG_PW, undefined, LOGIN_PORTALS.MEMBER);
    assert(orgSession.role === USER_ROLES.STUDENT, "Representative signs in immediately on /login");

    console.log("\n--- B4. Duplicates and takeover protection ---");
    const hashBefore = (await User.findOne({ email: STUDENT }).select("+password").lean())?.password;
    const dupe = await register({ name: "Mallory", email: STUDENT, password: "Different2026Pass" });
    assert(dupe.status === 409, "Duplicate email rejected", `status ${dupe.status}`);
    const dupeCase = await register({ name: "Mallory", email: STUDENT.replace("student", "STUDENT"), password: "Different2026Pass" });
    assert(dupeCase.status === 409, "Duplicate email rejected regardless of letter case");
    assert((await User.findOne({ email: STUDENT }).select("+password").lean())?.password === hashBefore, "Existing account's password untouched");
    const dupeMatric = await register({ name: "Other", email: mail("other"), password: STRONG_PW, matricNumber: "CSC/2026/901" });
    assert(dupeMatric.status === 409, "Duplicate matriculation number rejected");

    const UNVERIFIED = mail("oldunverified");
    const postCutoff = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() + 60 * 60 * 1000);
    const oldHash = await bcrypt.hash("Original2026Pass", 10);
    await User.collection.insertOne({ name: "Old Unverified", email: UNVERIFIED, password: oldHash, role: USER_ROLES.STUDENT, isVerified: false, status: "active", createdAt: postCutoff, updatedAt: postCutoff });
    const takeover = await register({ name: "Attacker", email: UNVERIFIED, password: "Attacker2026Pass" });
    assert(takeover.status === 409, "Existing unverified account cannot be re-registered (no password takeover)");
    const oldDoc = await User.findOne({ email: UNVERIFIED }).select("+password").lean();
    assert(oldDoc?.password === oldHash && oldDoc?.name === "Old Unverified" && oldDoc?.isVerified === false, "Existing unverified account unchanged");
    assert((await authenticateWithPassword(UNVERIFIED, "Original2026Pass")).role === USER_ROLES.STUDENT, "Existing unverified account can now sign in with its own password");

    console.log("\n--- B5. Existing accounts ---");
    const LEGACY = mail("legacy");
    const preCutoff = new Date(EMAIL_VERIFICATION_CUTOFF.getTime() - 30 * 24 * 60 * 60 * 1000);
    await User.collection.insertOne({ name: "Legacy", email: LEGACY, password: oldHash, role: USER_ROLES.STUDENT, isVerified: false, status: "active", createdAt: preCutoff, updatedAt: preCutoff });
    assert((await authenticateWithPassword(LEGACY, "Original2026Pass")).role === USER_ROLES.STUDENT, "Legacy (pre-cutoff) account signs in");
    assert((await User.findOne({ email: LEGACY }).lean())?.isVerified === false, "Legacy account's stored verification state not modified");
    const VERIFIED = mail("verified");
    await User.collection.insertOne({ name: "Verified", email: VERIFIED, password: oldHash, role: USER_ROLES.STUDENT, isVerified: true, emailVerifiedAt: postCutoff, status: "active", createdAt: postCutoff, updatedAt: postCutoff });
    assert((await authenticateWithPassword(VERIFIED, "Original2026Pass")).role === USER_ROLES.STUDENT, "Verified account signs in");
    assert((await errorOf(() => authenticateWithPassword(VERIFIED, "Wrong2026Password"))) !== null, "Wrong password still rejected");

    console.log("\n--- B6. Suspended accounts ---");
    await User.updateOne({ email: STUDENT }, { $set: { status: "suspended" } });
    assert((await errorOf(() => authenticateWithPassword(STUDENT, STRONG_PW))) instanceof AccountSuspendedError, "Suspended account cannot sign in");
    await User.updateOne({ email: STUDENT }, { $set: { status: "active" } });

    console.log("\n--- B7. Password recovery still works ---");
    const forgot = await call(forgotPOST, "/api/auth/forgot-password", { email: STUDENT });
    assert(forgot.status === 200 && forgot.json.success === true, "Forgot-password request accepted");
    const resetMail = outbox.find((m) => m.to === STUDENT);
    assert(Boolean(resetMail), "Password reset email was handed to the email client");
    const token = /token=([a-f0-9]{64})/.exec(resetMail?.text || "")?.[1] || "";
    const stored = await User.findOne({ email: STUDENT }).select("+passwordResetToken").lean();
    assert(Boolean(token) && Boolean(stored?.passwordResetToken) && stored?.passwordResetToken !== token, "Reset token stored only as a hash");
    const reset = await call(resetPOST, "/api/auth/reset-password", { token, email: STUDENT, password: "Renewed2026Pass", confirmPassword: "Renewed2026Pass" });
    assert(reset.status === 200, "Password reset with the emailed token succeeds");
    assert((await authenticateWithPassword(STUDENT, "Renewed2026Pass")).role === USER_ROLES.STUDENT, "Signs in with the new password");
    const unknown = await call(forgotPOST, "/api/auth/forgot-password", { email: mail("nobody") });
    assert(unknown.status === 200 && unknown.json.success === true, "Unknown email gets the same generic response (no enumeration)");

    console.log("\n--- B8. Registration rate limit ---");
    const ip = "198.51.100.77";
    let last = 0;
    for (let i = 0; i <= REGISTRATION_RATE_LIMIT; i++) {
      last = (await register({ name: "Flood", email: STUDENT, password: STRONG_PW }, ip)).status; // duplicates: no bcrypt cost
    }
    assert(last === 429, `Attempt ${REGISTRATION_RATE_LIMIT + 1} from one IP within an hour is refused`, `status ${last}`);
    const otherIp = await register({ name: "Fresh Person", email: mail("fresh"), password: STRONG_PW }, "198.51.100.78");
    assert(otherIp.status === 201, "Other networks are unaffected");

    console.log("\n--- B9. No verification activity anywhere ---");
    const regEmails = outbox.filter((m) => m.to !== STUDENT); // only the password-reset mail is expected
    assert(regEmails.length === 0, "Registrations and sign-ins sent no email at all");
    assert((await Otp.countDocuments(TEST)) === 0, "No verification codes created for any test account");

    console.log("\n--- B10. Isolation ---");
    assert((await nonTest()) === before, "No non-test user record was created, modified or deleted");
  } finally {
    await User.deleteMany(TEST);
    await RateLimitBucket.deleteMany(ourBuckets());
    await mongoose.disconnect();
  }
}

async function errorOf(fn: () => Promise<unknown>) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}

async function run() {
  const args = process.argv.slice(2);
  const unknownArgs = args.filter((arg) => arg !== "--no-db");
  if (unknownArgs.length > 0) {
    console.error(`Unknown argument(s): ${unknownArgs.join(" ")}. Use --no-db to run only the no-database tests.`);
    process.exitCode = 1;
    return;
  }
  const noDb = args.includes("--no-db");
  console.log(noDb ? "Mode: --no-db (Part A only; database tests skipped on purpose)" : "Mode: full (Part A + Part B; Part B must run)");

  setEmailMockHandler(async (options) => {
    outbox.push(options);
    return { success: true, id: `mock_${outbox.length}`, provider: "mock" };
  });
  muteApiErrors();

  let partAPassed = 0;
  let partAFailed = 0;
  let partBStatus = "";
  try {
    await partA();
    partAPassed = passed;
    partAFailed = failed;

    if (noDb) {
      partBStatus = "NOT RUN (skipped on purpose with --no-db; database behaviour is NOT verified by this run)";
    } else {
      const uri = process.env.MONGODB_URI || "";
      const problem = uri ? checkTestDatabase(uri) || checkTestEnvironment() : "MONGODB_URI not set";
      if (problem) {
        console.error(`\n❌ PART B (database) NOT RUN: ${problem}`);
        failed++;
        partBStatus = "NOT RUN, counted as a failure (database tests were required)";
      } else {
        try {
          await partB();
          if (passed + failed === partAPassed + partAFailed) {
            console.error("\n❌ PART B (database) ran no checks");
            failed++;
          }
        } catch (error) {
          console.error(`\n❌ PART B (database) did not complete: ${error instanceof Error ? error.message : String(error)}`);
          failed++;
        }
        partBStatus = `${passed - partAPassed} PASSED, ${failed - partAFailed} FAILED`;
      }
    }
  } finally {
    setEmailMockHandler(null);
    console.error = originalConsoleError;
  }

  console.log(`\nPART A (no database): ${partAPassed} PASSED, ${partAFailed} FAILED`);
  console.log(`PART B (database):    ${partBStatus}`);
  console.log(`\n📊 REGISTRATION RESULTS: ${passed} PASSED, ${failed} FAILED${noDb ? " (database tests NOT run: --no-db)" : ""}\n`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((error) => {
  console.error("❌ Test run crashed:", (error as Error)?.message || error);
  process.exitCode = 1;
});
