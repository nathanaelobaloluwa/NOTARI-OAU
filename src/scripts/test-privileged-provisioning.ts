/**
 * NOTARI 2.0 — Admin / Superadmin Provisioning & Role Enforcement Tests
 *
 * Isolation rules (enforced before connecting):
 *  - MONGODB_URI is read from the process environment only. .env.local is NOT
 *    loaded, so a production URI kept there for provisioning can never be picked up.
 *  - The database name must contain "test" (e.g. notari_test).
 *  - The host must be localhost/127.0.0.1, unless NOTARI_TEST_REMOTE_DB_CONFIRM is
 *    set to exactly "<host>/<database>" of a dedicated, separate test cluster.
 *  - Only records whose email starts with "test_privprov_" are created or deleted,
 *    and the run asserts that every other user record is untouched.
 *
 * Exercises the real code paths:
 *  - provisionPrivilegedAccount / verifyProvisionedAccount (src/lib/auth/provisioning.ts)
 *  - authenticateWithPassword portal enforcement (src/lib/auth/auth.ts)
 *  - middleware authorized() route matrix (src/lib/auth/auth.config.ts)
 *  - verifyRoleInDb, the database check behind requireAdmin/requireSuperadmin and
 *    the admin/superadmin page guards (src/lib/auth/rbac.ts)
 *
 * Usage: MONGODB_URI=mongodb://127.0.0.1:27017/notari_test npx tsx src/scripts/test-privileged-provisioning.ts
 */

import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { CredentialsSignin } from "next-auth";
import { User } from "../models/User";
import { USER_ROLES, LOGIN_PORTALS, LoginPortal } from "../constants/roles";
import {
  provisionPrivilegedAccount,
  verifyProvisionedAccount,
  validatePrivilegedPassword,
} from "../lib/auth/provisioning";
import {
  authenticateWithPassword,
  AccountSuspendedError,
  WrongPortalError,
  EmailNotVerifiedError,
} from "../lib/auth/auth";
import { authConfig } from "../lib/auth/auth.config";
import { verifyRoleInDb, isActiveAdminInDb, ForbiddenError } from "../lib/auth/rbac";

const PREFIX = "test_privprov_";
const ADMIN_EMAIL = `${PREFIX}admin@notari-test.local`;
const SUPER_EMAIL = `${PREFIX}super@notari-test.local`;
const STUDENT_EMAIL = `${PREFIX}student@notari-test.local`;
const ORGANIZER_EMAIL = `${PREFIX}organizer@notari-test.local`;
// Test-only throwaway passwords for a disposable database.
const ADMIN_PW = "Ife-Campus#Gate7Ledger";
const SUPER_PW = "Obafemi!Owner9Console";
const MEMBER_PW = "Member-Pass#2026xyz";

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

async function loginError(email: string, password: string, portal: LoginPortal): Promise<unknown> {
  try {
    await authenticateWithPassword(email, password, undefined, portal);
    return null;
  } catch (error) {
    return error;
  }
}

type AuthorizedFn = (params: unknown) => unknown;
const authorized = authConfig.callbacks!.authorized as unknown as AuthorizedFn;

function route(path: string, user: { role: string; isOrganizer?: boolean } | null) {
  const result = authorized({
    auth: user ? { user } : null,
    request: { nextUrl: new URL(`http://notari.test${path}`) },
  });
  if (result instanceof Response) {
    const location = new URL(result.headers.get("location") || "");
    return `redirect:${location.pathname}`;
  }
  return result === true ? "allow" : "deny";
}

/** Returns an error message if the URI is not an acceptable disposable test database. */
function checkTestDatabase(uri: string): string | null {
  const match = /^(mongodb(?:\+srv)?):\/\/(?:.*@)?([^/?]+)\/([^?]+)/.exec(uri.trim());
  if (!match) return "MONGODB_URI must be a mongodb:// URI that names a database, e.g. mongodb://127.0.0.1:27017/notari_test";
  const [, scheme, hosts, database] = match;
  if (!/test/i.test(database)) return `Database name "${database}" must contain "test".`;
  const local =
    scheme === "mongodb" &&
    hosts.split(",").every((h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h.trim()));
  if (local) return null;
  if (process.env.NOTARI_TEST_REMOTE_DB_CONFIRM === `${hosts}/${database}`) return null;
  return `Non-local host. Only a dedicated test cluster may be used, by setting NOTARI_TEST_REMOTE_DB_CONFIRM to exactly "<host>/<database>".`;
}

const TEST_EMAIL_FILTER = { email: { $regex: `^${PREFIX}`, $options: "i" } };
const NON_TEST_FILTER = { email: { $not: new RegExp(`^${PREFIX}`, "i") } };

async function fingerprintNonTestUsers(): Promise<string> {
  const docs = await User.find(NON_TEST_FILTER).select("+password").sort({ _id: 1 }).lean();
  return JSON.stringify(docs.map((d) => [String(d._id), d.email, d.role, d.status, d.password, String(d.updatedAt)]));
}

async function run() {
  const uri = process.env.MONGODB_URI || "";
  const problem = checkTestDatabase(uri);
  if (problem) {
    console.error(`Refusing to run: ${problem}`);
    process.exit(1);
  }
  await mongoose.connect(uri, { bufferCommands: false, serverSelectionTimeoutMS: 5000 });
  await User.init();
  await User.deleteMany(TEST_EMAIL_FILTER);
  const nonTestBefore = await fingerprintNonTestUsers();

  try {
    console.log("\n--- 1. Password & input validation ---");
    assert(validatePrivilegedPassword("short1!A", ADMIN_EMAIL).length > 0, "Short password rejected");
    assert(validatePrivilegedPassword("alllowercase12345!", ADMIN_EMAIL).length > 0, "Password without uppercase rejected");
    assert(validatePrivilegedPassword("NotariPassword#2026", ADMIN_EMAIL).length > 0, "Password with common words rejected");
    assert(validatePrivilegedPassword(ADMIN_PW, ADMIN_EMAIL).length === 0, "Strong password accepted");
    const invalid = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: "not-an-email", name: "X Admin", password: ADMIN_PW });
    assert(invalid.status === "invalid", "Invalid email refused before touching the DB");
    const badRole = await provisionPrivilegedAccount({ role: "student" as never, email: ADMIN_EMAIL, name: "X", password: ADMIN_PW });
    assert(badRole.status === "invalid", "Non-privileged role refused by provisioning");

    console.log("\n--- 2. Successful Admin & Superadmin provisioning ---");
    const admin = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: ADMIN_EMAIL, name: "Test Admin", password: ADMIN_PW });
    assert(admin.status === "created", "Admin account created");
    const superadmin = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: SUPER_EMAIL, name: "Test Superadmin", password: SUPER_PW, allowAdditionalSuperadmin: true });
    assert(superadmin.status === "created", "Superadmin account created");

    console.log("\n--- 3. Password hashing & verification ---");
    const adminCheck = await verifyProvisionedAccount(ADMIN_EMAIL, ADMIN_PW, USER_ROLES.ADMIN);
    assert(adminCheck.hashed && adminCheck.passwordMatches && adminCheck.roleMatches && adminCheck.active, "Admin: bcrypt hash stored, verifies, correct role, active+verified");
    const superCheck = await verifyProvisionedAccount(SUPER_EMAIL, SUPER_PW, USER_ROLES.SUPERADMIN);
    assert(superCheck.hashed && superCheck.passwordMatches && superCheck.roleMatches && superCheck.active, "Superadmin: bcrypt hash stored, verifies, correct role, active+verified");
    const rawAdmin = await User.findOne({ email: ADMIN_EMAIL }).select("+password").lean();
    assert(rawAdmin?.password !== ADMIN_PW && rawAdmin?.password?.startsWith("$2"), "No plaintext password in the database");
    assert(!(await bcrypt.compare(SUPER_PW, rawAdmin!.password!)), "Admin hash does not accept the Superadmin password");

    console.log("\n--- 4. Duplicate prevention & no silent promotion ---");
    const hashBefore = rawAdmin!.password;
    const dupe = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: ADMIN_EMAIL, name: "Dupe", password: "Different#Pass2026zz" });
    const afterDupe = await User.findOne({ email: ADMIN_EMAIL }).select("+password name").lean();
    assert(dupe.status === "exists", "Re-provisioning the same email reports 'exists'");
    assert(afterDupe?.password === hashBefore && afterDupe?.name === "Test Admin", "Existing admin password and name untouched");
    assert((await User.countDocuments({ email: ADMIN_EMAIL })) === 1, "Still exactly one account for that email");

    await User.create({ name: "Test Student", email: STUDENT_EMAIL, password: await bcrypt.hash(MEMBER_PW, 10), role: USER_ROLES.STUDENT, isVerified: true });
    await User.create({ name: "Test Organizer", email: ORGANIZER_EMAIL, password: await bcrypt.hash(MEMBER_PW, 10), role: USER_ROLES.ORGANIZER, isOrganizer: true, isVerified: true });
    const promote = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: STUDENT_EMAIL, name: "Promote", password: SUPER_PW, allowAdditionalSuperadmin: true });
    const studentAfter = await User.findOne({ email: STUDENT_EMAIL }).lean();
    assert(promote.status === "exists" && studentAfter?.role === USER_ROLES.STUDENT, "Existing student is NOT promoted to superadmin");
    const promoteAdmin = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: ADMIN_EMAIL, name: "Promote", password: SUPER_PW, allowAdditionalSuperadmin: true });
    assert(promoteAdmin.status === "exists" && (await User.findOne({ email: ADMIN_EMAIL }).lean())?.role === USER_ROLES.ADMIN, "Existing admin is NOT promoted to superadmin");
    const secondSuper = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: `${PREFIX}super2@notari-test.local`, name: "Second", password: "Another#Owner42Vault" });
    assert(secondSuper.status === "superadmin_exists", "Second superadmin blocked without explicit --additional-superadmin");

    const upperDupe = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: ADMIN_EMAIL.toUpperCase(), name: "Upper", password: "Different#Pass2026zz" });
    assert(upperDupe.status === "exists", "Duplicate check is case-insensitive (UPPERCASE email reports 'exists')");
    // A record written outside Mongoose with mixed-case email (schema lowercasing bypassed).
    const legacyMixed = `${PREFIX}Legacy.Mixed@Notari-Test.local`;
    await User.collection.insertOne({ name: "Legacy Mixed", email: legacyMixed, role: USER_ROLES.STUDENT, createdAt: new Date(), updatedAt: new Date() });
    const mixedDupe = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: legacyMixed.toLowerCase(), name: "Mixed", password: "Different#Pass2026zz" });
    assert(mixedDupe.status === "exists", "Mixed-case legacy record is detected as an existing account");
    assert((await User.collection.countDocuments({ email: { $regex: `^${PREFIX}legacy\\.mixed@`, $options: "i" } })) === 1, "No duplicate created beside the mixed-case record");

    const reused = await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: `${PREFIX}admin2@notari-test.local`, name: "Reuse", password: SUPER_PW });
    assert(reused.status === "password_reused", "Admin cannot reuse the Superadmin's password");
    assert((await User.countDocuments({ email: `${PREFIX}admin2@notari-test.local` })) === 0, "Rejected password reuse creates nothing");

    console.log("\n--- 5. Portal enforcement (server-side, DB role) ---");
    const adminOk = await authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.ADMIN);
    assert(adminOk.role === USER_ROLES.ADMIN, "Admin signs in on the Admin portal");
    const superOk = await authenticateWithPassword(SUPER_EMAIL, SUPER_PW, undefined, LOGIN_PORTALS.SUPERADMIN);
    assert(superOk.role === USER_ROLES.SUPERADMIN, "Superadmin signs in on the Superadmin portal");
    assert((await loginError(ADMIN_EMAIL, ADMIN_PW, LOGIN_PORTALS.SUPERADMIN)) instanceof WrongPortalError, "Admin rejected on the Superadmin portal");
    assert((await loginError(SUPER_EMAIL, SUPER_PW, LOGIN_PORTALS.ADMIN)) instanceof WrongPortalError, "Superadmin rejected on the Admin portal");
    assert((await loginError(ADMIN_EMAIL, ADMIN_PW, LOGIN_PORTALS.MEMBER)) instanceof WrongPortalError, "Admin rejected on the student/organizer portal");
    assert((await loginError(STUDENT_EMAIL, MEMBER_PW, LOGIN_PORTALS.ADMIN)) instanceof WrongPortalError, "Student rejected on the Admin portal");
    assert((await loginError(ORGANIZER_EMAIL, MEMBER_PW, LOGIN_PORTALS.SUPERADMIN)) instanceof WrongPortalError, "Organizer rejected on the Superadmin portal");
    const studentOk = await authenticateWithPassword(STUDENT_EMAIL, MEMBER_PW, undefined, LOGIN_PORTALS.MEMBER);
    assert(studentOk.role === USER_ROLES.STUDENT, "Student still signs in directly on /login (no OTP)");

    const wrongPw = await loginError(ADMIN_EMAIL, "Wrong#Password2026x", LOGIN_PORTALS.ADMIN);
    const noUser = await loginError(`${PREFIX}nobody@notari-test.local`, ADMIN_PW, LOGIN_PORTALS.ADMIN);
    const isGeneric = (e: unknown) => e instanceof CredentialsSignin && !(e instanceof WrongPortalError) && !(e instanceof AccountSuspendedError) && !(e instanceof EmailNotVerifiedError);
    assert(isGeneric(wrongPw) && isGeneric(noUser), "Wrong password and unknown email give the same generic error (no account enumeration)");
    const wrongPwOtherPortal = await loginError(ADMIN_EMAIL, "Wrong#Password2026x", LOGIN_PORTALS.SUPERADMIN);
    assert(isGeneric(wrongPwOtherPortal), "Wrong password on another portal does not reveal the account's role");

    console.log("\n--- 6. Suspended accounts ---");
    await User.updateOne({ email: ADMIN_EMAIL }, { $set: { status: "suspended" } });
    assert((await loginError(ADMIN_EMAIL, ADMIN_PW, LOGIN_PORTALS.ADMIN)) instanceof AccountSuspendedError, "Suspended admin cannot sign in");
    assert(isGeneric(await loginError(ADMIN_EMAIL, "Wrong#Password2026x", LOGIN_PORTALS.ADMIN)), "Suspension is not revealed without the correct password");
    await User.updateOne({ email: ADMIN_EMAIL }, { $set: { status: "active" } });

    console.log("\n--- 7. Server-side DB role verification (APIs + page guards) ---");
    const adminId = String((await User.findOne({ email: ADMIN_EMAIL }).lean())!._id);
    const superId = String((await User.findOne({ email: SUPER_EMAIL }).lean())!._id);
    const studentId = String((await User.findOne({ email: STUDENT_EMAIL }).lean())!._id);
    const organizerId = String((await User.findOne({ email: ORGANIZER_EMAIL }).lean())!._id);
    const ADMIN_SET = [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN];
    const SUPER_SET = [USER_ROLES.SUPERADMIN];
    const rejects = async (fn: () => Promise<unknown>) => {
      try { await fn(); return false; } catch (e) { return e instanceof ForbiddenError; }
    };
    assert((await verifyRoleInDb(adminId, ADMIN_SET)) === USER_ROLES.ADMIN, "requireAdmin: admin allowed");
    assert((await verifyRoleInDb(superId, ADMIN_SET)) === USER_ROLES.SUPERADMIN, "requireAdmin: superadmin allowed (keeps Admin capability)");
    assert(await rejects(() => verifyRoleInDb(adminId, SUPER_SET)), "requireSuperadmin: admin forbidden (Financial, Users & roles APIs)");
    assert((await verifyRoleInDb(superId, SUPER_SET)) === USER_ROLES.SUPERADMIN, "requireSuperadmin: superadmin allowed");
    assert(await rejects(() => verifyRoleInDb(studentId, ADMIN_SET)), "requireAdmin: student forbidden");
    assert(await rejects(() => verifyRoleInDb(organizerId, ADMIN_SET)), "requireAdmin: organizer forbidden");
    assert(await rejects(() => verifyRoleInDb(organizerId, SUPER_SET)), "requireSuperadmin: organizer forbidden");
    assert(await rejects(() => verifyRoleInDb(new mongoose.Types.ObjectId().toString(), ADMIN_SET)), "requireAdmin: deleted/unknown user forbidden");
    assert((await isActiveAdminInDb(adminId)) && !(await isActiveAdminInDb(studentId)), "isActiveAdminInDb: admin true, student false");

    await User.updateOne({ _id: superId }, { $set: { status: "suspended" } });
    assert(await rejects(() => verifyRoleInDb(superId, SUPER_SET)), "Suspended superadmin forbidden even with a valid session");
    await User.updateOne({ _id: superId }, { $set: { status: "active" } });
    await User.updateOne({ _id: adminId }, { $set: { status: "suspended" } });
    assert(!(await isActiveAdminInDb(adminId)), "Suspended admin fails the inline API check");
    await User.updateOne({ _id: adminId }, { $set: { status: "active" } });
    // Stale JWT: session still says superadmin, DB role is now admin → DB wins.
    await User.updateOne({ _id: superId }, { $set: { role: USER_ROLES.ADMIN } });
    assert(await rejects(() => verifyRoleInDb(superId, SUPER_SET)), "Demoted superadmin loses Superadmin access despite stale JWT role");
    await User.updateOne({ _id: superId }, { $set: { role: USER_ROLES.SUPERADMIN } });

    console.log("\n--- 8. Route protection matrix (middleware authorized()) ---");
    const A = { role: USER_ROLES.ADMIN };
    const S = { role: USER_ROLES.SUPERADMIN };
    const ST = { role: USER_ROLES.STUDENT };
    const OR = { role: USER_ROLES.ORGANIZER, isOrganizer: true };
    const cases: Array<[string, { role: string; isOrganizer?: boolean } | null, string]> = [
      ["/admin", A, "allow"],
      ["/admin/events", A, "allow"],
      ["/admin/financial", A, "redirect:/admin"],
      ["/admin/users", A, "redirect:/admin"],
      ["/superadmin", A, "redirect:/admin"],
      ["/superadmin", S, "allow"],
      ["/admin", S, "allow"],
      ["/admin/financial", S, "allow"],
      ["/admin/users", S, "allow"],
      ["/admin", ST, "redirect:/student"],
      ["/superadmin", ST, "redirect:/student"],
      ["/admin", OR, "redirect:/organizer"],
      ["/superadmin", OR, "redirect:/organizer"],
      ["/admin/financial", OR, "redirect:/organizer"],
      ["/admin", null, "redirect:/login/admin"],
      ["/superadmin", null, "redirect:/login/superadmin"],
      ["/admin/financial", null, "redirect:/login/superadmin"],
      ["/student", A, "redirect:/admin"],
      ["/student", S, "redirect:/superadmin"],
      ["/organizer", S, "redirect:/superadmin"],
      ["/login/admin", A, "redirect:/admin"],
      ["/login/superadmin", S, "redirect:/superadmin"],
      ["/login", S, "redirect:/superadmin"],
      ["/student", ST, "allow"],
      ["/organizer", OR, "allow"],
    ];
    for (const [path, user, expected] of cases) {
      const actual = route(path, user);
      assert(actual === expected, `${user ? user.role : "anonymous"} → ${path} = ${expected}`, `got ${actual}`);
    }

    console.log("\n--- 9. Isolation ---");
    assert((await fingerprintNonTestUsers()) === nonTestBefore, "No non-test user record was created, modified or deleted");
  } finally {
    await User.deleteMany(TEST_EMAIL_FILTER);
    const leftovers = await User.countDocuments(TEST_EMAIL_FILTER);
    assert(leftovers === 0, "Cleanup removed every test record", `${leftovers} left`);
    await mongoose.disconnect();
  }

  console.log(`\n📊 PRIVILEGED PROVISIONING RESULTS: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((error) => {
  console.error("❌ Test run crashed:", error);
  process.exitCode = 1;
});
