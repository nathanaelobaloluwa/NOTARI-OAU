/**
 * NOTARI 2.0 — Admin Management security & regression tests
 *
 * Runs against an ISOLATED test database only (see ./lib/test-db-guard.ts):
 *   $env:MONGODB_URI = "mongodb://127.0.0.1:27017/notari_test"
 *   npx tsx src/scripts/test-admin-management.ts
 *
 * Exercises the real service layer used by the Superadmin Console APIs
 * (src/lib/admin/admin-management.ts), the credentials login path, the
 * DB-verified role/session checks and the middleware route rules. Outgoing
 * email is captured in memory by the email client's test hook; captured
 * invitation tokens are never printed.
 */

import crypto from "crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { User } from "../models/User";
import { AdminInvitation } from "../models/AdminInvitation";
import { AdminAuditLog } from "../models/AdminAuditLog";
import { USER_ROLES, LOGIN_PORTALS } from "../constants/roles";
import { setEmailMockHandler, SendEmailOptions } from "../lib/email/client";
import { provisionPrivilegedAccount } from "../lib/auth/provisioning";
import { authenticateWithPassword, AccountSuspendedError, WrongPortalError } from "../lib/auth/auth";
import { verifyRoleInDb, ForbiddenError } from "../lib/auth/rbac";
import { authConfig } from "../lib/auth/auth.config";
import {
  createAdminInvitation,
  resendAdminInvitation,
  cancelAdminInvitation,
  getInvitationByToken,
  acceptAdminInvitation,
  updateAdminAccess,
  getAdminManagementOverview,
  AdminManagementError,
  MAX_INVITATION_SENDS,
  MAX_INVITATIONS_PER_DAY,
  Actor,
} from "../lib/admin/admin-management";
import { checkTestDatabase } from "./lib/test-db-guard";

const PREFIX = "test_adminmgmt_";
const mail = (local: string) => `${PREFIX}${local}@notari-test.local`;
const SUPER_EMAIL = mail("owner");
const SUPER2_EMAIL = mail("owner2");
const STUDENT_EMAIL = mail("student");
// Throwaway test-only passwords for a disposable database.
const SUPER_PW = "Obafemi!Owner9Console";
const SUPER2_PW = "Second!Owner7Vault";
const ADMIN_PW = "Ife-Campus#Gate7Ledger";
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

const outbox: SendEmailOptions[] = [];
function lastTokenFor(email: string): string | null {
  for (let i = outbox.length - 1; i >= 0; i--) {
    const m = outbox[i];
    if (m.to !== email) continue;
    const match = /accept-invitation#token=([A-Za-z0-9_\-%]+)/.exec(m.text || m.html);
    return match ? decodeURIComponent(match[1]) : null;
  }
  return null;
}

async function errorOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
const mgmtStatus = (e: unknown) => (e instanceof AdminManagementError ? e.status : null);

type AuthorizedFn = (params: unknown) => unknown;
const authorized = authConfig.callbacks!.authorized as unknown as AuthorizedFn;
function route(path: string, role: string) {
  const result = authorized({
    auth: { user: { role } },
    request: { nextUrl: new URL(`http://notari.test${path}`) },
  });
  if (result instanceof Response) return `redirect:${new URL(result.headers.get("location") || "").pathname}`;
  return result === true ? "allow" : "deny";
}

const TEST_USERS = { email: { $regex: `^${PREFIX}`, $options: "i" } };
const NON_TEST_USERS = { email: { $not: new RegExp(`^${PREFIX}`, "i") } };

async function fingerprintNonTestUsers(): Promise<string> {
  const docs = await User.find(NON_TEST_USERS).select("+password").sort({ _id: 1 }).lean();
  return JSON.stringify(docs.map((d) => [String(d._id), d.email, d.role, d.status, d.password, d.sessionVersion, String(d.updatedAt)]));
}

async function cleanup() {
  await User.deleteMany(TEST_USERS);
  await AdminInvitation.deleteMany(TEST_USERS);
  await AdminAuditLog.deleteMany({
    $or: [
      { targetEmail: { $regex: `^${PREFIX}`, $options: "i" } },
      { actorEmail: { $regex: `^${PREFIX}`, $options: "i" } },
    ],
  });
}

async function run() {
  const problem = checkTestDatabase(process.env.MONGODB_URI || "");
  if (problem) {
    console.error(`Refusing to run: ${problem}`);
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI!, { bufferCommands: false, serverSelectionTimeoutMS: 5000 });
  await Promise.all([User.init(), AdminInvitation.init(), AdminAuditLog.init()]);
  await cleanup();
  const nonTestBefore = await fingerprintNonTestUsers();
  setEmailMockHandler(async (options) => {
    outbox.push(options);
    return { success: true, id: `mock_${outbox.length}`, provider: "mock" };
  });

  try {
    // ── Fixtures ──
    const sp = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: SUPER_EMAIL, name: "Test Owner", password: SUPER_PW, allowAdditionalSuperadmin: true });
    const sp2 = await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: SUPER2_EMAIL, name: "Test Owner Two", password: SUPER2_PW, allowAdditionalSuperadmin: true });
    if (sp.status !== "created" || sp2.status !== "created") throw new Error("Superadmin fixtures could not be created");
    const owner: Actor = { id: sp.userId, sessionVersion: 0 };
    const owner2: Actor = { id: sp2.userId, sessionVersion: 0 };
    await User.create({ name: "Test Student", email: STUDENT_EMAIL, password: await bcrypt.hash(MEMBER_PW, 10), role: USER_ROLES.STUDENT, isVerified: true });

    console.log("\n--- A. Superadmin sign-in ---");
    const ownerLogin = await authenticateWithPassword(SUPER_EMAIL, SUPER_PW, undefined, LOGIN_PORTALS.SUPERADMIN);
    assert(ownerLogin.role === USER_ROLES.SUPERADMIN, "Superadmin signs in through /login/superadmin");
    assert(route("/superadmin", USER_ROLES.SUPERADMIN) === "allow" && route("/superadmin/admins", USER_ROLES.SUPERADMIN) === "allow", "Superadmin reaches /superadmin and Admin Management");
    assert(route("/login/superadmin", USER_ROLES.SUPERADMIN) === "redirect:/superadmin", "Signed-in Superadmin is sent to /superadmin");

    console.log("\n--- B. Create invitation ---");
    const ADMIN_EMAIL = mail("newadmin");
    const created = await createAdminInvitation(owner, { name: "New Admin", email: ADMIN_EMAIL.toUpperCase() });
    assert(created.emailSent, "Superadmin creates an Admin invitation and the email is sent");
    const token1 = lastTokenFor(ADMIN_EMAIL);
    assert(Boolean(token1) && token1!.length >= 40, "Invitation email carries a long random token in the URL fragment");
    const inv = await AdminInvitation.findById(created.invitationId).select("+tokenHash +deliverable").lean();
    assert(inv?.email === ADMIN_EMAIL, "Invitation email normalised to lowercase");
    assert(inv?.tokenHash === crypto.createHash("sha256").update(token1!).digest("hex") && inv?.tokenHash !== token1, "Only the SHA-256 hash of the token is stored");
    const auditDump = JSON.stringify(await AdminAuditLog.find({ targetEmail: ADMIN_EMAIL }).lean());
    assert(!auditDump.includes(token1!), "Raw token does not appear in the audit log");
    assert((await getInvitationByToken(token1!))?.email === ADMIN_EMAIL, "Valid token resolves to the invitee");
    assert(mgmtStatus(await errorOf(() => createAdminInvitation(owner, { name: "Again", email: ADMIN_EMAIL }))) === 409, "Second pending invitation to the same address is refused");
    assert(mgmtStatus(await errorOf(() => createAdminInvitation(owner, { name: "X", email: "not-an-email" }))) === 400, "Invalid email refused");

    console.log("\n--- C. Invitee establishes their password ---");
    const weak = await acceptAdminInvitation({ token: token1!, password: "short" });
    assert(weak.status === "weak_password", "Weak password rejected");
    assert((await getInvitationByToken(token1!)) !== null, "Rejected weak password does not consume the token");
    const accepted = await acceptAdminInvitation({ token: token1!, password: ADMIN_PW });
    assert(accepted.status === "accepted", "Invited person sets their own password");
    const adminDoc = await User.findOne({ email: ADMIN_EMAIL }).select("+password").lean();
    assert(adminDoc?.role === USER_ROLES.ADMIN && adminDoc?.isVerified === true && adminDoc?.status === "active", "Account created with role admin, verified, active");
    assert(Boolean(adminDoc?.password?.startsWith("$2")) && adminDoc?.password !== ADMIN_PW && (await bcrypt.compare(ADMIN_PW, adminDoc!.password!)), "Password stored only as a bcrypt hash");
    assert(String(adminDoc?.invitedBy) === sp.userId, "Account records which Superadmin invited it");
    const reused = await acceptAdminInvitation({ token: token1!, password: "Another#Strong2026pw" });
    assert(reused.status === "invalid", "Reused invitation token is rejected");
    assert((await User.countDocuments({ email: ADMIN_EMAIL })) === 1, "Exactly one account exists for the invited address");
    const invAfter = await AdminInvitation.findById(created.invitationId).select("+tokenHash").lean();
    assert(invAfter?.status === "accepted" && !invAfter?.tokenHash, "Invitation marked accepted and its token hash removed");

    console.log("\n--- D. Admin portal separation ---");
    const adminLogin = await authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.ADMIN);
    assert(adminLogin.role === USER_ROLES.ADMIN, "Admin signs in through /login/admin");
    assert((await errorOf(() => authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.SUPERADMIN))) instanceof WrongPortalError, "Admin cannot sign in through /login/superadmin");
    assert((await errorOf(() => authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.MEMBER))) instanceof WrongPortalError, "Admin cannot sign in through the student/organizer page");
    const adminId = String(adminDoc!._id);
    const adminActor: Actor = { id: adminId, sessionVersion: adminLogin.sessionVersion };

    console.log("\n--- E. Admin cannot manage administrators or reach Superadmin areas ---");
    assert(isForbidden(await errorOf(() => createAdminInvitation(adminActor, { name: "Sneaky", email: mail("sneaky") }))), "Admin cannot create another Admin");
    assert((await AdminInvitation.countDocuments({ email: mail("sneaky") })) === 0, "No invitation was recorded for the Admin's attempt");
    assert(isForbidden(await errorOf(() => updateAdminAccess(adminActor, adminId, "reactivate"))), "Admin cannot change their own access");
    assert(isForbidden(await errorOf(() => getAdminManagementOverview(adminActor))), "Admin cannot view Admin Management");
    assert(isForbidden(await errorOf(() => verifyRoleInDb(adminId, [USER_ROLES.SUPERADMIN], adminActor.sessionVersion))), "Admin is refused by the Superadmin API check (requireSuperadmin)");
    for (const path of ["/superadmin", "/superadmin/admins", "/admin/financial", "/admin/users"]) {
      assert(route(path, USER_ROLES.ADMIN) === "redirect:/admin", `Admin direct URL ${path} → /admin`);
    }
    assert(route("/superadmin/admins", USER_ROLES.STUDENT) === "redirect:/student", "Student cannot open Admin Management");
    const studentId = String((await User.findOne({ email: STUDENT_EMAIL }).lean())!._id);
    assert(isForbidden(await errorOf(() => createAdminInvitation({ id: studentId }, { name: "S", email: mail("s2") }))), "Student cannot create an Admin");
    assert((await User.findOne({ email: ADMIN_EMAIL }).lean())?.role === USER_ROLES.ADMIN, "Admin's role is unchanged (no self-promotion)");

    console.log("\n--- F. Superadmins cannot be created or changed through Admin Management ---");
    assert(mgmtStatus(await errorOf(() => updateAdminAccess(owner, sp2.userId, "suspend"))) === 404, "Superadmin accounts are not manageable here");
    assert(mgmtStatus(await errorOf(() => updateAdminAccess(owner, studentId, "suspend"))) === 404, "Student accounts are not manageable here");
    assert((await User.findById(sp2.userId).lean())?.status === "active", "Other Superadmin untouched");

    console.log("\n--- G. Suspend / reactivate / session revocation ---");
    const oldSession = adminActor.sessionVersion ?? 0;
    assert((await verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], oldSession)) === USER_ROLES.ADMIN, "Admin session valid before suspension");
    await updateAdminAccess(owner, adminId, "suspend");
    assert((await User.findById(adminId).lean())?.status === "suspended", "Superadmin suspends the Admin");
    assert(isForbidden(await errorOf(() => verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], oldSession))), "Suspended Admin's existing session loses access");
    assert((await errorOf(() => authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.ADMIN))) instanceof AccountSuspendedError, "Suspended Admin cannot sign in");
    assert(mgmtStatus(await errorOf(() => updateAdminAccess(owner, adminId, "suspend"))) === 409, "Suspending twice is refused");
    await updateAdminAccess(owner, adminId, "reactivate");
    assert((await User.findById(adminId).lean())?.status === "active", "Superadmin reactivates the Admin");
    assert(isForbidden(await errorOf(() => verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], oldSession))), "Session from before the suspension stays invalid after reactivation");
    const relogin = await authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.ADMIN);
    assert((await verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], relogin.sessionVersion)) === USER_ROLES.ADMIN, "Reactivated Admin works after signing in again");

    console.log("\n--- H. Revoke ---");
    await updateAdminAccess(owner, adminId, "revoke");
    const revokedDoc = await User.findById(adminId).lean();
    assert(Boolean(revokedDoc?.adminAccessRevokedAt) && String(revokedDoc?.adminAccessRevokedBy) === sp.userId, "Revocation recorded with the acting Superadmin");
    assert(isForbidden(await errorOf(() => verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], relogin.sessionVersion))), "Revoked Admin's old session loses access");
    assert(isForbidden(await errorOf(() => verifyRoleInDb(adminId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], revokedDoc?.sessionVersion))), "Revoked access cannot be used even with a current session version");
    assert(mgmtStatus(await errorOf(() => updateAdminAccess(owner, adminId, "reactivate"))) === 409, "Revoked access cannot be reactivated");
    assert((await errorOf(() => authenticateWithPassword(ADMIN_EMAIL, ADMIN_PW, undefined, LOGIN_PORTALS.ADMIN))) instanceof AccountSuspendedError, "Revoked Admin cannot sign in");

    console.log("\n--- I. Expiry, resend limits, cancellation ---");
    const EXP_EMAIL = mail("expiring");
    const expInv = await createAdminInvitation(owner, { name: "Expiring Admin", email: EXP_EMAIL });
    const expToken = lastTokenFor(EXP_EMAIL)!;
    await AdminInvitation.updateOne({ _id: expInv.invitationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert((await getInvitationByToken(expToken)) === null, "Expired invitation does not resolve");
    assert((await acceptAdminInvitation({ token: expToken, password: ADMIN_PW })).status === "invalid", "Expired invitation is rejected");
    assert(mgmtStatus(await errorOf(() => resendAdminInvitation(owner, expInv.invitationId))) === 429, "Resend refused during the cooldown");
    await AdminInvitation.updateOne({ _id: expInv.invitationId }, { $set: { lastSentAt: new Date(Date.now() - 10 * 60 * 1000) } });
    const resent = await resendAdminInvitation(owner, expInv.invitationId);
    const newToken = lastTokenFor(EXP_EMAIL)!;
    assert(resent.emailSent && newToken !== expToken, "Resend issues a fresh token and new expiry");
    assert((await getInvitationByToken(expToken)) === null && (await getInvitationByToken(newToken)) !== null, "Previous link stops working after resend");
    await AdminInvitation.updateOne({ _id: expInv.invitationId }, { $set: { sendCount: MAX_INVITATION_SENDS, lastSentAt: new Date(Date.now() - 10 * 60 * 1000) } });
    assert(mgmtStatus(await errorOf(() => resendAdminInvitation(owner, expInv.invitationId))) === 429, "Resend limit enforced");
    await cancelAdminInvitation(owner, expInv.invitationId);
    assert((await acceptAdminInvitation({ token: newToken, password: ADMIN_PW })).status === "invalid", "Cancelled invitation is rejected");
    assert((await User.countDocuments({ email: EXP_EMAIL })) === 0, "No account created from expired/cancelled invitations");
    assert(isForbidden(await errorOf(() => resendAdminInvitation({ id: adminId }, expInv.invitationId))), "Admin cannot resend invitations");

    console.log("\n--- J. Duplicate accounts & no enumeration ---");
    const studentBefore = await User.findOne({ email: STUDENT_EMAIL }).select("+password").lean();
    const dupe = await createAdminInvitation(owner, { name: "Existing Student", email: STUDENT_EMAIL });
    assert(dupe.emailSent && typeof dupe.invitationId === "string", "Inviting an existing account returns the same result shape (no enumeration)");
    const dupeInv = await AdminInvitation.findById(dupe.invitationId).select("+tokenHash +deliverable").lean();
    assert(dupeInv?.deliverable === false && !dupeInv?.tokenHash, "No usable token exists for an address that already has an account");
    assert(lastTokenFor(STUDENT_EMAIL) === null, "Existing account receives a notice, not a setup link");
    const overview = await getAdminManagementOverview(owner);
    const listed = overview.invitations.find((i) => i.id === dupe.invitationId);
    assert(listed?.status === "pending" && !("deliverable" in (listed as object)), "Console lists it like any pending invitation");
    const studentAfter = await User.findOne({ email: STUDENT_EMAIL }).select("+password").lean();
    assert(studentAfter?.role === USER_ROLES.STUDENT && studentAfter?.password === studentBefore?.password, "Existing student record unchanged");

    const RACE_EMAIL = mail("race");
    await createAdminInvitation(owner, { name: "Race Admin", email: RACE_EMAIL });
    const raceToken = lastTokenFor(RACE_EMAIL)!;
    await User.create({ name: "Registered Meanwhile", email: RACE_EMAIL, password: await bcrypt.hash(MEMBER_PW, 10), role: USER_ROLES.STUDENT, isVerified: true });
    assert((await acceptAdminInvitation({ token: raceToken, password: ADMIN_PW })).status === "invalid", "Invitation rejected if the address registered in the meantime");
    const raceUsers = await User.find({ email: RACE_EMAIL }).lean();
    assert(raceUsers.length === 1 && raceUsers[0].role === USER_ROLES.STUDENT, "No duplicate account and no promotion of the registered user");

    const ORPHAN_EMAIL = mail("orphan");
    await createAdminInvitation(owner2, { name: "Orphan Admin", email: ORPHAN_EMAIL });
    const orphanToken = lastTokenFor(ORPHAN_EMAIL)!;
    await User.updateOne({ _id: sp2.userId }, { $set: { status: "suspended" } });
    assert((await acceptAdminInvitation({ token: orphanToken, password: ADMIN_PW })).status === "invalid", "Invitation from a since-suspended Superadmin cannot be accepted");
    assert(isForbidden(await errorOf(() => createAdminInvitation(owner2, { name: "X Y", email: mail("x") }))), "Suspended Superadmin cannot invite");

    console.log("\n--- K. Rate limit ---");
    let limited = false;
    for (let i = 0; i < MAX_INVITATIONS_PER_DAY + 1 && !limited; i++) {
      const err = await errorOf(() => createAdminInvitation(owner, { name: `Bulk ${i}`, email: mail(`bulk${i}`) }));
      if (mgmtStatus(err) === 429) limited = true;
    }
    assert(limited, `Daily invitation cap (${MAX_INVITATIONS_PER_DAY}) enforced`);

    console.log("\n--- L. Audit trail ---");
    const audit = await AdminAuditLog.find({ actorEmail: SUPER_EMAIL }).lean();
    const actions = new Set(audit.map((a) => a.action));
    for (const a of ["admin_invitation_created", "admin_invitation_resent", "admin_invitation_cancelled", "admin_suspended", "admin_reactivated", "admin_access_revoked"]) {
      assert(actions.has(a as never), `Audit records "${a}" with the acting Superadmin and a timestamp`);
    }
    assert((await AdminAuditLog.countDocuments({ action: "admin_invitation_accepted", targetEmail: ADMIN_EMAIL })) === 1, "Audit records the invitation acceptance");
    const allAudit = JSON.stringify(await AdminAuditLog.find({ targetEmail: { $regex: `^${PREFIX}` } }).lean());
    assert(![ADMIN_PW, SUPER_PW, token1!, newToken].some((secret) => allAudit.includes(secret)), "No passwords or tokens in audit records");

    console.log("\n--- M. Isolation ---");
    assert((await fingerprintNonTestUsers()) === nonTestBefore, "No non-test user record was created, modified or deleted");
  } finally {
    setEmailMockHandler(null);
    await cleanup();
    assert((await User.countDocuments(TEST_USERS)) === 0 && (await AdminInvitation.countDocuments(TEST_USERS)) === 0, "Cleanup removed all test records");
    await mongoose.disconnect();
  }

  console.log(`\n📊 ADMIN MANAGEMENT RESULTS: ${passed} PASSED, ${failed} FAILED\n`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((error) => {
  console.error("❌ Test run crashed:", (error as Error)?.message || error);
  process.exitCode = 1;
});
