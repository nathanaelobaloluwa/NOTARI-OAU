/**
 * NOTARI 2.0 — Organizer access, role-based sessions and privileged accounts
 *
 * Part A runs without a database: middleware route matrix, dashboard routing,
 * session-token rules, page-guard redirects and static wiring checks.
 * Part B needs an ISOLATED test database (see ./lib/test-db-guard.ts).
 *
 * Two modes, so the database tests can never be skipped silently:
 *   npm run test:organizer-access         Part A + Part B. Part B is required:
 *                                         the run FAILS if it cannot run.
 *     $env:MONGODB_URI = "mongodb://127.0.0.1:27017/notari_test"
 *   npm run test:organizer-access:no-db   (or --no-db) Part A only, on purpose.
 *                                         Database behaviour is NOT verified.
 *
 * Part B calls the real login function (authenticateWithPassword), the real
 * organizer authorization (authorizeOrganizerSession, the database half of
 * requireApprovedOrganizer), the real session-claims refresh (nodeJwtCallback)
 * and the real provisioning function. Test passwords are random, generated in
 * memory and never printed. This script never loads .env.local.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { USER_ROLES, LOGIN_PORTALS, ORGANIZER_STATUS, LoginPortal, dashboardPathForRole } from "../constants/roles";
import { authConfig } from "../lib/auth/auth.config";
import { checkTestDatabase, checkTestEnvironment, connectTestDatabase } from "./lib/test-db-guard";

const PREFIX = "test_orgacc_";
const mail = (local: string) => `${PREFIX}${local}@oauife.edu.ng`;
/** Random strong password (upper, lower, digit, symbol). Never logged. */
const newPassword = () => `Qz${crypto.randomBytes(12).toString("base64url")}7#`;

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

async function errorOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}

type AuthorizedFn = (params: unknown) => unknown;
const authorized = authConfig.callbacks!.authorized as unknown as AuthorizedFn;
/** Middleware decision for a path, given session claims (null = signed out). */
function route(p: string, claims: { role: string; isOrganizer?: boolean } | null) {
  const r = authorized({
    auth: claims ? { user: claims } : null,
    request: { nextUrl: new URL(`http://n.test${p}`) },
  });
  if (r instanceof Response) {
    const loc = new URL(r.headers.get("location") || "");
    return `redirect:${loc.pathname}${loc.search}`;
  }
  return r === true ? "allow" : "deny";
}

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");
function walk(dir: string, out: string[] = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const STUDENT = { role: USER_ROLES.STUDENT, isOrganizer: false };
const ORGANIZER = { role: USER_ROLES.STUDENT, isOrganizer: true };
const ADMIN = { role: USER_ROLES.ADMIN, isOrganizer: false };
const SUPERADMIN = { role: USER_ROLES.SUPERADMIN, isOrganizer: false };

async function partA() {
  console.log("\n--- A1. Middleware: organizer routes ---");
  const NOT_APPROVED = "redirect:/student?organizer=not-approved";
  assert(route("/organizer", null) === "deny", "Signed-out visitor to /organizer is sent to sign in");
  assert(route("/organizer", STUDENT) === NOT_APPROVED, "Student without organizer access: /organizer → /student with explanation");
  assert(route("/organizer/events/new", STUDENT) === NOT_APPROVED, "Student: direct deep organizer URL → /student with explanation");
  assert(route("/organizer/scanner", STUDENT) === NOT_APPROVED, "Student: /organizer/scanner → /student with explanation");
  assert(route("/organizer", ORGANIZER) === "allow", "Approved organizer claim: /organizer allowed (pre-check only)");
  assert(route("/organizer/events", ORGANIZER) === "allow", "Approved organizer claim: deep organizer URL allowed (pre-check only)");
  assert(route("/organizer", ADMIN) === "redirect:/admin", "Admin: /organizer → /admin");
  assert(route("/organizer", SUPERADMIN) === "redirect:/superadmin", "Superadmin: /organizer → /superadmin");

  console.log("\n--- A2. Middleware: admin and superadmin routes ---");
  assert(route("/admin", ORGANIZER) === "redirect:/organizer", "Organizer: /admin → /organizer");
  assert(route("/admin/approvals", ORGANIZER) === "redirect:/organizer", "Organizer: /admin/approvals → /organizer");
  assert(route("/superadmin", ORGANIZER) === "redirect:/organizer", "Organizer: /superadmin → /organizer");
  assert(route("/admin/users", ORGANIZER) === "redirect:/organizer", "Organizer: /admin/users → /organizer");
  assert(route("/admin", STUDENT) === "redirect:/student", "Student: /admin → /student");
  assert(route("/superadmin", STUDENT) === "redirect:/student", "Student: /superadmin → /student");
  assert(route("/admin", ADMIN) === "allow", "Admin: /admin allowed");
  assert(route("/superadmin", ADMIN) === "redirect:/admin", "Admin: /superadmin → /admin");
  assert(route("/admin/users", ADMIN) === "redirect:/admin", "Admin: superadmin-only /admin/users → /admin");
  assert(route("/superadmin", SUPERADMIN) === "allow", "Superadmin: /superadmin allowed");
  assert(route("/admin", SUPERADMIN) === "allow", "Superadmin: /admin allowed");
  assert(route("/admin", null)?.startsWith("redirect:/login/admin"), "Signed out: /admin → /login/admin");
  assert(route("/superadmin", null)?.startsWith("redirect:/login/superadmin"), "Signed out: /superadmin → /login/superadmin");

  console.log("\n--- A3. Dashboard routing (refresh keeps the right dashboard) ---");
  assert(dashboardPathForRole(USER_ROLES.STUDENT, false) === "/student", "Student → /student");
  assert(dashboardPathForRole(USER_ROLES.STUDENT, true) === "/organizer", "Approved organizer → /organizer");
  assert(dashboardPathForRole(USER_ROLES.ADMIN, true) === "/admin", "Admin → /admin, even with an organizer flag");
  assert(dashboardPathForRole(USER_ROLES.SUPERADMIN) === "/superadmin", "Superadmin → /superadmin");
  for (const p of ["/", "/login"]) {
    assert(route(p, ORGANIZER) === "redirect:/organizer", `Signed-in organizer visiting ${p} → /organizer`);
    assert(route(p, STUDENT) === "redirect:/student", `Signed-in student visiting ${p} → /student`);
  }
  assert(route("/student", ORGANIZER) === "allow", "Approved organizer can still open /student (keeps student role)");
  assert(
    [1, 2, 3].every(() => route("/organizer", ORGANIZER) === "allow" && route("/student", STUDENT) === "allow"),
    "Repeated requests with the same session keep the same decision"
  );

  console.log("\n--- A4. Session token cannot be edited by the browser ---");
  const baseJwt = authConfig.callbacks!.jwt! as unknown as (p: unknown) => Promise<Record<string, unknown>>;
  const forged = await baseJwt({
    token: { id: "x", role: USER_ROLES.STUDENT, isOrganizer: false, sessionVersion: 0 },
    trigger: "update",
    session: { role: USER_ROLES.SUPERADMIN, isOrganizer: true, sessionVersion: 99, name: "Renamed" },
  });
  assert(
    forged.role === USER_ROLES.STUDENT && forged.isOrganizer === false && forged.sessionVersion === 0,
    "session.update() data cannot change role, organizer flag or sessionVersion"
  );

  const { nodeJwtCallback } = await import("../lib/auth/auth");
  const nodeJwt = nodeJwtCallback as unknown as (p: unknown) => Promise<Record<string, unknown> | null>;
  const signedIn = await nodeJwt({
    token: {},
    user: { id: "u1", role: USER_ROLES.STUDENT, isOrganizer: true, sessionVersion: 3 },
    trigger: "signIn",
  });
  assert(
    signedIn?.role === USER_ROLES.STUDENT && signedIn?.isOrganizer === true && typeof signedIn?.claimsCheckedAt === "number",
    "Sign-in copies the database-built claims into the token and stamps claimsCheckedAt"
  );
  const fresh = { id: "u1", role: USER_ROLES.STUDENT, isOrganizer: true, sessionVersion: 3, claimsCheckedAt: Date.now() };
  const kept = await nodeJwt({ token: { ...fresh } });
  assert(kept?.isOrganizer === true && kept?.role === USER_ROLES.STUDENT, "Recently checked token is reused without a database read");

  console.log("\n--- A5. Organizer page guard redirects ---");
  const { organizerGuardRedirect } = await import("../lib/auth/page-guards");
  const { AuthorizationError, ForbiddenError, OrganizerAccessError } = await import("../lib/auth/rbac");
  assert(organizerGuardRedirect(new AuthorizationError("x")) === "/login?callbackUrl=/organizer", "Signed out → /login");
  assert(organizerGuardRedirect(new OrganizerAccessError("not_approved")) === "/student?organizer=not-approved", "Not approved → /student with explanation");
  assert(organizerGuardRedirect(new OrganizerAccessError("staff_account")) === "/student?organizer=not-approved", "Staff account reason → not-approved page");
  assert(organizerGuardRedirect(new OrganizerAccessError("organizer_role_not_approved")) === "/organizer-access", "Legacy organizer role without approval → /organizer-access (no loop via /student)");
  const matcher = read("src/middleware.ts");
  assert(!/organizer-access/.test(matcher) && !/session-ended/.test(matcher), "/organizer-access and /session-ended are outside the middleware (cannot redirect-loop)");
  assert(fs.existsSync(path.join(process.cwd(), "src/app/(auth)/organizer-access/page.tsx")), "/organizer-access page exists");
  // Every guard destination must be a page the middleware will not bounce back to /organizer.
  for (const [claims, label] of [[{ role: USER_ROLES.STUDENT, isOrganizer: false }, "student"], [{ role: USER_ROLES.ORGANIZER, isOrganizer: false }, "legacy organizer"]] as const) {
    const dest = label === "student" ? "/student?organizer=not-approved" : "/organizer-access";
    const next = dest.startsWith("/organizer-access") ? "allow" : route(dest.split("?")[0], claims);
    assert(next === "allow", `Guard destination for a ${label} is reachable without another redirect`, next);
  }
  assert(organizerGuardRedirect(new OrganizerAccessError("account_suspended")) === "/session-ended", "Suspended → /session-ended (signs out)");
  assert(organizerGuardRedirect(new OrganizerAccessError("session_outdated")) === "/session-ended", "Outdated session → /session-ended");
  assert(organizerGuardRedirect(new ForbiddenError("x")) === "/session-ended", "Other permission failure → /session-ended");
  assert(organizerGuardRedirect(new Error("db down")) === null, "Unexpected error is not turned into a redirect");

  console.log("\n--- A6. Wiring (static checks) ---");
  const layout = read("src/app/organizer/layout.tsx");
  assert(/await guardOrganizerPage\(\)/.test(layout), "Organizer layout runs the server-side database guard");
  const organizerApi = walk(path.join(process.cwd(), "src/app/api/organizer")).filter((f) => f.endsWith("route.ts"));
  const unguarded = organizerApi.filter((f) => {
    const s = fs.readFileSync(f, "utf8");
    if (f.includes(`${path.sep}apply${path.sep}`)) return false; // students apply here
    return !/requireApprovedOrganizer\(\)|isEligibleOrganizer\(/.test(s);
  });
  assert(unguarded.length === 0, `All ${organizerApi.length} organizer API routes use the database organizer check`, unguarded.join(", "));
  const allSrc = walk(path.join(process.cwd(), "src")).filter((f) => !f.includes(`${path.sep}scripts${path.sep}`));
  const oldSignature = allSrc.filter((f) => /requireApprovedOrganizer\((true|false)\)/.test(fs.readFileSync(f, "utf8")));
  assert(oldSignature.length === 0, "No caller can skip the database check (old requireApprovedOrganizer(false) removed)", oldSignature.join(", "));
  const apiFiles = walk(path.join(process.cwd(), "src/app/api"));
  const trustsJwtFlag = apiFiles.filter((f) => /session\??\.user\??\)?\s*(as[^)]*\))?\??\.isOrganizer/.test(fs.readFileSync(f, "utf8")));
  assert(trustsJwtFlag.length === 0, "No API route authorizes from the session's organizer flag", trustsJwtFlag.join(", "));
  const events = read("src/app/api/events/route.ts");
  assert(/requireApprovedOrganizer\(\)/.test(events), "Event creation (POST /api/events) uses the database organizer check");

  const loginForm = read("src/components/auth/portal-login-form.tsx");
  assert(!/cosmetic/i.test(loginForm), "Organizer tab is no longer cosmetic");
  assert(/memberTab === "organizer" && !isApprovedOrganizer/.test(loginForm) && /\/student\?organizer=not-approved/.test(loginForm), "Organizer tab: non-approved accounts get the explanation page");
  assert(/portal,\s*\n\s*redirect: false/.test(loginForm) && !/memberTab,?\s*\n\s*redirect/.test(loginForm), "Tab choice is not sent to the server as a role");
  const studentPage = read("src/app/student/page.tsx");
  assert(/getOrganizerEligibility\(/.test(studentPage) && /ORGANIZER_ACCESS_EXPLANATIONS/.test(studentPage), "Student dashboard uses database eligibility and shows the explanation");
  assert(/organizer-apply/.test(studentPage), "Student dashboard links to the organizer application");

  console.log("\n--- A7. No self-promotion, no shared passwords ---");
  const register = read("src/app/api/auth/register/route.ts");
  assert(/isOrganizer:\s*false/.test(register) && /role:\s*USER_ROLES\.STUDENT/.test(register), "Registration always creates a student without organizer access");
  const apply = read("src/app/api/organizer/apply/route.ts");
  assert(!/isOrganizer:\s*true/.test(apply) && !/findByIdAndUpdate|User\.update/.test(apply), "Applying never grants organizer access or edits the user");
  const review = read("src/app/api/admin/organizers/applications/[id]/review/route.ts");
  assert(/isAdminRole\(/.test(review) && /isActiveAdminInDb\(/.test(review), "Only database-verified Admins/Superadmins can approve applications");
  const users = read("src/app/api/admin/users/route.ts");
  assert(/requireSuperadmin\(\)/.test(users), "Direct user role/flag changes are Superadmin-only");

  console.log("\n--- A8. No organizer access without an approved application ---");
  const { isDirectOrganizerGrant, ORGANIZER_GRANT_REFUSED_MESSAGE } = await import("../lib/admin/organizer-grant-policy");
  const plain = { role: USER_ROLES.STUDENT, isOrganizer: false };
  const approvedStudentOrganizer = { role: USER_ROLES.STUDENT, isOrganizer: true };
  const legacyOrganizer = { role: USER_ROLES.ORGANIZER, isOrganizer: true };
  assert(isDirectOrganizerGrant(plain, { role: USER_ROLES.ORGANIZER, isOrganizer: true }), "Old 'Make Organizer' request (role organizer + flag) is refused");
  assert(isDirectOrganizerGrant(plain, { role: USER_ROLES.ORGANIZER }), "Setting role organizer alone is refused");
  assert(isDirectOrganizerGrant(plain, { isOrganizer: true }), "Setting the organizer flag alone is refused");
  assert(isDirectOrganizerGrant(plain, { isOrganizer: "yes" }), "Truthy non-boolean organizer flag is refused");
  assert(isDirectOrganizerGrant(approvedStudentOrganizer, { role: USER_ROLES.ORGANIZER }), "Approved student organizer can't be switched to the legacy organizer role");
  assert(!isDirectOrganizerGrant(legacyOrganizer, { role: USER_ROLES.STUDENT, isOrganizer: false }), "'Revert to Student' (removing access) is still allowed");
  assert(!isDirectOrganizerGrant(approvedStudentOrganizer, { isOrganizer: false }), "Removing the organizer flag is allowed");
  assert(!isDirectOrganizerGrant(plain, {}) && !isDirectOrganizerGrant(plain, { role: USER_ROLES.STUDENT }), "Status-only and student-role updates are unaffected");
  assert(/Approvals/.test(ORGANIZER_GRANT_REFUSED_MESSAGE), "Refusal message points to the approval workflow");
  const usersRoute = read("src/app/api/admin/users/route.ts");
  const grantCheckAt = usersRoute.indexOf("isDirectOrganizerGrant(targetUser");
  assert(grantCheckAt > 0 && grantCheckAt < usersRoute.indexOf("targetUser.role = role") && grantCheckAt < usersRoute.indexOf("targetUser.save()"), "Users API checks for organizer grants before changing anything");
  assert(!/isOrganizer\s*=\s*true/.test(usersRoute), "Users API never sets the organizer flag");
  const usersUi = read("src/components/admin/AdminUsersClient.tsx");
  assert(!/Make Organizer/.test(usersUi) && !/role:\s*USER_ROLES\.ORGANIZER/.test(usersUi) && !/isOrganizer:\s*true/.test(usersUi), "'Make Organizer' button removed from the Users screen");
  assert(/href="\/admin\/approvals"/.test(usersUi), "Users screen links to Organizer approvals instead");
  const grantWriters = allSrc.filter((f) => !f.includes("organizer-portal-shell") && /isOrganizer:\s*true|\.isOrganizer\s*=\s*true/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(process.cwd(), f).split(path.sep).join("/"))
    .filter((f) => !["src/lib/auth/rbac.ts", "src/lib/auth/organizer-eligibility.ts"].includes(f));
  assert(
    grantWriters.length === 1 && grantWriters[0] === "src/app/api/admin/organizers/applications/[id]/review/route.ts",
    "The application approval route is the only code that grants organizer access",
    grantWriters.join(", ")
  );
  const reviewSrc = read("src/app/api/admin/organizers/applications/[id]/review/route.ts");
  assert(/OrganizerProfile\.findOneAndUpdate/.test(reviewSrc) && /ORGANIZER_STATUS\.APPROVED|status:\s*"approved"/.test(reviewSrc), "Approval creates/activates the approved organizer profile in the same step");

  const pwHits = allSrc.filter((f) => /ORGANIZER_PASSWORD|DEFAULT_ORGANIZER|organizer_password/i.test(fs.readFileSync(f, "utf8")));
  assert(pwHits.length === 0, "No shared/universal organizer password anywhere in the app", pwHits.join(", "));
}

async function partB() {
  const { User } = await import("../models/User");
  const { OrganizerProfile } = await import("../models/OrganizerProfile");
  const { OrganizerApplication } = await import("../models/OrganizerApplication");
  const { authenticateWithPassword, AccountSuspendedError, WrongPortalError, nodeJwtCallback, loadSessionClaims } =
    await import("../lib/auth/auth");
  const { authorizeOrganizerSession, verifyRoleInDb, isActiveAdminInDb, OrganizerAccessError, ForbiddenError } =
    await import("../lib/auth/rbac");
  const { getLatestOrganizerApplicationState, ORGANIZER_ACCESS_EXPLANATIONS } = await import("../lib/auth/organizer-eligibility");
  const { provisionPrivilegedAccount, verifyProvisionedAccount } = await import("../lib/auth/provisioning");
  const nodeJwt = nodeJwtCallback as unknown as (p: unknown) => Promise<Record<string, unknown> | null>;

  await connectTestDatabase({ bufferCommands: false, serverSelectionTimeoutMS: 5000 });
  await Promise.all([User.init(), OrganizerProfile.init(), OrganizerApplication.init()]);

  const TEST = { email: { $regex: `^${PREFIX}`, $options: "i" } };
  async function cleanup() {
    const ids = (await User.find(TEST).select("_id").lean()).map((u) => u._id);
    await OrganizerProfile.deleteMany({ userId: { $in: ids } });
    await OrganizerApplication.deleteMany({ userId: { $in: ids } });
    await User.deleteMany(TEST);
  }
  await cleanup();

  const nonTest = async () =>
    JSON.stringify(
      (await User.find({ email: { $not: new RegExp(`^${PREFIX}`, "i") } }).select("+password").sort({ _id: 1 }).lean()).map((u) => [
        String(u._id), u.email, u.role, u.status, u.isOrganizer, u.password, u.sessionVersion, String(u.updatedAt),
      ])
    );
  const before = await nonTest();
  const profilesBefore = await OrganizerProfile.countDocuments({});

  const passwords = new Map<string, string>();
  async function makeUser(local: string, extra: Record<string, unknown> = {}) {
    const email = mail(local);
    const pw = newPassword();
    passwords.set(email, pw);
    const user = await User.create({
      name: `Test ${local}`,
      email,
      password: await bcrypt.hash(pw, 10),
      role: USER_ROLES.STUDENT,
      isOrganizer: false,
      status: "active",
      ...extra,
    });
    return { id: user._id.toString(), email };
  }
  async function makeProfile(userId: string, status: string) {
    await OrganizerProfile.create({
      userId,
      organizerType: "individual",
      organizationName: "Test Organizer",
      category: "Individual Student Organizer",
      description: "Test",
      contactEmail: mail("contact"),
      contactPhone: "08000000000",
      status,
    });
  }
  async function makeApplication(userId: string, status: string) {
    await OrganizerApplication.create({ userId, applicantType: "individual", status, applicantName: "Test", description: "Test" });
  }
  const login = (email: string, portal: LoginPortal = LOGIN_PORTALS.MEMBER) => authenticateWithPassword(email, passwords.get(email)!, undefined, portal);
  /** The session user a route handler would see (as requireAuth builds it). */
  const sessionUser = (s: { id: string; role: string; isOrganizer?: boolean; sessionVersion?: number }) => ({
    id: s.id, name: "T", email: "", role: s.role as never, isOrganizer: Boolean(s.isOrganizer), sessionVersion: Number(s.sessionVersion || 0),
  });
  const organizerCheck = (s: Parameters<typeof sessionUser>[0]) => errorOf(() => authorizeOrganizerSession(sessionUser(s)));
  const reasonOf = (e: unknown) => (e instanceof OrganizerAccessError ? e.reason : e === null ? "allowed" : String(e));
  /** Simulates a token whose 60-second claims window has expired. */
  const dueToken = (s: { id: string; role: string; isOrganizer?: boolean; sessionVersion?: number }, override: Record<string, unknown> = {}) => ({
    id: s.id, role: s.role, isOrganizer: Boolean(s.isOrganizer), sessionVersion: Number(s.sessionVersion || 0), claimsCheckedAt: Date.now() - 120_000, ...override,
  });

  try {
    console.log("\n--- B1. Normal student login ---");
    const student = await makeUser("student");
    const sSession = await login(student.email);
    assert(sSession.role === USER_ROLES.STUDENT && sSession.isOrganizer === false, "Student signs in with role student, no organizer access");
    assert(dashboardPathForRole(sSession.role, sSession.isOrganizer) === "/student", "Student lands on /student");

    console.log("\n--- B2. Approved organizer login ---");
    const org = await makeUser("organizer", { isOrganizer: true });
    await makeProfile(org.id, ORGANIZER_STATUS.APPROVED);
    await makeApplication(org.id, "approved");
    const oSession = await login(org.email);
    assert(oSession.role === USER_ROLES.STUDENT && oSession.isOrganizer === true, "Approved organizer signs in on the normal page; keeps role student, gets organizer access");
    assert(dashboardPathForRole(oSession.role, oSession.isOrganizer) === "/organizer", "Approved organizer lands on /organizer");
    assert(route("/organizer", oSession) === "allow", "Middleware lets the session into /organizer");
    const granted = await authorizeOrganizerSession(sessionUser(oSession));
    assert(granted.isOrganizer === true && Boolean(granted.organizerProfile), "Organizer portal/API check passes from the database, with the approved profile");
    assert((await errorOf(() => login(org.email, LOGIN_PORTALS.ADMIN))) instanceof WrongPortalError, "Organizer credentials refused on /login/admin");

    console.log("\n--- B3. Unapproved organizer application ---");
    const applicant = await makeUser("applicant");
    await makeApplication(applicant.id, "pending");
    const aSession = await login(applicant.email);
    assert(aSession.isOrganizer === false && dashboardPathForRole(aSession.role, aSession.isOrganizer) === "/student", "Pending applicant signs in as a student and lands on /student");
    assert(reasonOf(await organizerCheck(aSession)) === "not_approved", "Pending applicant refused by the organizer check (not_approved)");
    const state = await getLatestOrganizerApplicationState(applicant.id);
    assert(state === "pending" && ORGANIZER_ACCESS_EXPLANATIONS[state].includes("being reviewed"), "Explanation says the application is under review");
    const forgedApplicant = await organizerCheck({ ...aSession, isOrganizer: true });
    assert(reasonOf(forgedApplicant) === "not_approved", "Session claiming organizer access is ignored (database decides)");

    const flagOnly = await makeUser("flagonly", { isOrganizer: true });
    assert(reasonOf(await organizerCheck({ id: flagOnly.id, role: USER_ROLES.STUDENT, isOrganizer: true })) === "not_approved", "Organizer flag without an approved profile is not enough");
    const legacy = await makeUser("legacyorg", { role: USER_ROLES.ORGANIZER, isOrganizer: true });
    const legacySession = await login(legacy.email);
    assert(legacySession.isOrganizer === false, "Legacy organizer-role account without approved profile: no organizer access at sign-in");
    const legacyErr = await organizerCheck(legacySession);
    assert(reasonOf(legacyErr) === "organizer_role_not_approved", "…refused with its own reason");
    const { organizerGuardRedirect: guardTo } = await import("../lib/auth/page-guards");
    assert(guardTo(legacyErr) === "/organizer-access", "…and sent to /organizer-access, not into a /student ↔ /organizer loop");
    await makeProfile(legacy.id, ORGANIZER_STATUS.APPROVED);
    assert(reasonOf(await organizerCheck(legacySession)) === "allowed", "Legacy organizer with an approved profile keeps access");
    const profileSuspended = await makeUser("profsusp", { isOrganizer: true });
    await makeProfile(profileSuspended.id, ORGANIZER_STATUS.SUSPENDED);
    assert(reasonOf(await organizerCheck({ id: profileSuspended.id, role: USER_ROLES.STUDENT, isOrganizer: true })) === "not_approved", "Suspended organizer profile is refused");

    console.log("\n--- B3b. Approval after sign-in reaches the existing session ---");
    const staleToken = dueToken(aSession);
    // Same database writes as POST /api/admin/organizers/applications/[id]/review (approve).
    await OrganizerApplication.updateOne({ userId: applicant.id }, { status: "approved" });
    await User.updateOne({ _id: applicant.id }, { isOrganizer: true });
    await makeProfile(applicant.id, ORGANIZER_STATUS.APPROVED);
    assert(reasonOf(await organizerCheck(aSession)) === "allowed", "Organizer APIs accept the newly approved account immediately, old session included");
    const refreshed = await nodeJwt({ token: staleToken });
    assert(refreshed?.isOrganizer === true && refreshed?.role === USER_ROLES.STUDENT, "Session claims refresh to organizer access (no re-login needed)");
    const viaUpdate = await nodeJwt({ token: { ...staleToken, claimsCheckedAt: Date.now() }, trigger: "update" });
    assert(viaUpdate?.isOrganizer === true, "session.update() (Organizer Portal button) refreshes immediately");

    console.log("\n--- B4. Suspended organizer ---");
    const susp = await makeUser("suspended", { isOrganizer: true });
    await makeProfile(susp.id, ORGANIZER_STATUS.APPROVED);
    const suspSession = await login(susp.email);
    assert(suspSession.isOrganizer === true, "(setup) organizer was active at sign-in");
    await User.updateOne({ _id: susp.id }, { status: "suspended" });
    assert((await errorOf(() => login(susp.email))) instanceof AccountSuspendedError, "Suspended organizer cannot sign in");
    assert(reasonOf(await organizerCheck(suspSession)) === "account_suspended", "Existing session refused by organizer APIs/pages (account_suspended)");
    assert((await nodeJwt({ token: dueToken(suspSession) })) === null, "Existing session is ended at the next claims refresh");
    assert((await loadSessionClaims(susp.id, Number(suspSession.sessionVersion || 0))) === null, "No session claims for a suspended account");
    await User.updateOne({ _id: susp.id }, { status: "active", $inc: { sessionVersion: 1 } });
    assert(reasonOf(await organizerCheck(suspSession)) === "session_outdated", "After reactivation, sessions from before the suspension stay invalid");

    console.log("\n--- B5. Student attempting organizer APIs ---");
    assert(reasonOf(await organizerCheck(sSession)) === "not_approved", "Student refused (OrganizerAccessError → 403)");
    assert(reasonOf(await organizerCheck({ ...sSession, role: USER_ROLES.ORGANIZER, isOrganizer: true })) === "not_approved", "Forged organizer role/flag in the session is refused");
    const e5 = await organizerCheck(sSession);
    assert(e5 instanceof ForbiddenError, "Refusal is a ForbiddenError, which the routes turn into HTTP 403");

    console.log("\n--- B6. Student opening organizer URLs directly ---");
    for (const p of ["/organizer", "/organizer/events", "/organizer/events/new", "/organizer/scanner", "/organizer/profile"]) {
      assert(route(p, sSession) === "redirect:/student?organizer=not-approved", `Middleware: ${p} → /student with explanation`);
    }
    const { organizerGuardRedirect } = await import("../lib/auth/page-guards");
    assert(organizerGuardRedirect(e5) === "/student?organizer=not-approved", "Server page guard (behind a forged cookie) also redirects to /student");

    console.log("\n--- B7. Organizer attempting admin routes ---");
    assert(route("/admin", oSession) === "redirect:/organizer" && route("/superadmin", oSession) === "redirect:/organizer", "Middleware sends the organizer back to /organizer");
    assert((await errorOf(() => verifyRoleInDb(org.id, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], 0))) instanceof ForbiddenError, "Database admin check refuses the organizer");
    assert((await isActiveAdminInDb(org.id, 0)) === false, "isActiveAdminInDb is false for the organizer");
    assert((await errorOf(() => verifyRoleInDb(org.id, [USER_ROLES.ADMIN], 0))) instanceof ForbiddenError, "Forged admin claims do not help (role read from the database)");

    console.log("\n--- B8. Organizer dashboard survives refresh ---");
    const recent = await nodeJwt({ token: { ...dueToken(oSession), claimsCheckedAt: Date.now() } });
    assert(recent?.isOrganizer === true, "Refresh within the claims window keeps organizer access");
    const later = await nodeJwt({ token: dueToken(oSession) });
    assert(later?.isOrganizer === true && later?.role === USER_ROLES.STUDENT, "Refresh after the window re-reads the database and keeps organizer access");
    assert(route("/organizer", { role: String(later?.role), isOrganizer: Boolean(later?.isOrganizer) }) === "allow", "Refreshed session still opens /organizer");
    assert(reasonOf(await organizerCheck(oSession)) === "allowed", "Server guard still allows after refresh");

    console.log("\n--- B9. Role-based session handling ---");
    const forged = await nodeJwt({ token: dueToken(sSession, { role: USER_ROLES.SUPERADMIN, isOrganizer: true }) });
    assert(forged?.role === USER_ROLES.STUDENT && forged?.isOrganizer === false, "Database overwrites forged role/organizer claims at refresh");
    assert((await nodeJwt({ token: dueToken(sSession, { sessionVersion: 42 }) })) === null, "Wrong sessionVersion ends the session");
    await User.updateOne({ _id: org.id }, { isOrganizer: false });
    const revoked = await nodeJwt({ token: dueToken(oSession) });
    assert(revoked?.isOrganizer === false && reasonOf(await organizerCheck(oSession)) === "not_approved", "Removing organizer access takes effect on the existing session");
    await User.updateOne({ _id: org.id }, { isOrganizer: true });

    console.log("\n--- B10. Superadmin provisioning ---");
    const existingSuperadmins = await User.countDocuments({ role: USER_ROLES.SUPERADMIN });
    const saEmail = mail("superadmin");
    const saPw = newPassword();
    const sa = await provisionPrivilegedAccount({
      role: USER_ROLES.SUPERADMIN, email: saEmail, name: "Test Superadmin", password: saPw,
      allowAdditionalSuperadmin: existingSuperadmins > 0,
    });
    assert(sa.status === "created", "Superadmin account created", sa.status);
    const saDoc = await User.findOne({ email: saEmail }).select("+password").lean();
    assert(saDoc?.role === USER_ROLES.SUPERADMIN && saDoc?.password?.startsWith("$2") && saDoc.password !== saPw, "Stored with role superadmin and a bcrypt hash");
    assert((await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: mail("superadmin2"), name: "Second", password: newPassword() })).status === "superadmin_exists", "A second superadmin is refused without --additional-superadmin");
    assert((await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: saEmail.toUpperCase(), name: "Dup", password: newPassword(), allowAdditionalSuperadmin: true })).status === "exists", "Existing email (any casing) is never modified");
    assert((await provisionPrivilegedAccount({ role: USER_ROLES.SUPERADMIN, email: mail("weak"), name: "Weak", password: "short", allowAdditionalSuperadmin: true })).status === "invalid", "Weak password refused");
    assert(await verifyProvisionedAccount(saEmail, saPw, USER_ROLES.SUPERADMIN), "Provisioned password verifies");

    console.log("\n--- B11. Superadmin login ---");
    const saSession = await authenticateWithPassword(saEmail, saPw, undefined, LOGIN_PORTALS.SUPERADMIN);
    assert(saSession.role === USER_ROLES.SUPERADMIN, "Signs in on /login/superadmin");
    assert(dashboardPathForRole(saSession.role, saSession.isOrganizer) === "/superadmin" && route("/superadmin", saSession) === "allow", "Lands on and can open /superadmin");
    assert((await verifyRoleInDb(String(saDoc?._id), [USER_ROLES.SUPERADMIN], Number(saSession.sessionVersion || 0))) === USER_ROLES.SUPERADMIN, "Superadmin pages' database check passes");
    assert((await errorOf(() => authenticateWithPassword(saEmail, saPw, undefined, LOGIN_PORTALS.MEMBER))) instanceof WrongPortalError, "Refused on /login");
    assert((await errorOf(() => authenticateWithPassword(saEmail, saPw, undefined, LOGIN_PORTALS.ADMIN))) instanceof WrongPortalError, "Refused on /login/admin");
    assert(saSession.isOrganizer === false && reasonOf(await organizerCheck({ ...saSession, role: USER_ROLES.STUDENT })) === "staff_account", "Staff accounts never gain organizer status via a forged student claim");

    console.log("\n--- B12. Admin / Superadmin separation ---");
    assert((await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: mail("admin_reuse"), name: "Reuse", password: saPw })).status === "password_reused", "Admin cannot reuse the Superadmin's password");
    const adEmail = mail("admin");
    const adPw = newPassword();
    assert((await provisionPrivilegedAccount({ role: USER_ROLES.ADMIN, email: adEmail, name: "Test Admin", password: adPw })).status === "created", "Admin created with its own password");
    const adSession = await authenticateWithPassword(adEmail, adPw, undefined, LOGIN_PORTALS.ADMIN);
    assert(adSession.role === USER_ROLES.ADMIN && dashboardPathForRole(adSession.role) === "/admin", "Admin signs in on /login/admin and lands on /admin");
    assert((await errorOf(() => authenticateWithPassword(adEmail, adPw, undefined, LOGIN_PORTALS.SUPERADMIN))) instanceof WrongPortalError, "Admin refused on /login/superadmin");
    assert((await errorOf(() => authenticateWithPassword(saEmail, adPw, undefined, LOGIN_PORTALS.SUPERADMIN))) !== null, "Admin password does not unlock the Superadmin");
    assert(route("/superadmin", adSession) === "redirect:/admin", "Admin sent away from /superadmin");
    const adId = String((await User.findOne({ email: adEmail }).lean())?._id);
    assert((await errorOf(() => verifyRoleInDb(adId, [USER_ROLES.SUPERADMIN], 0))) instanceof ForbiddenError, "Database superadmin check refuses the Admin");

    console.log("\n--- B13. Isolation ---");
    assert((await nonTest()) === before, "No non-test user record was changed");
    assert((await OrganizerProfile.countDocuments({})) - profilesBefore === (await OrganizerProfile.countDocuments({ contactEmail: mail("contact") })), "Only this script's organizer profiles were added");
  } finally {
    await cleanup();
    await mongoose.disconnect();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const unknownArgs = args.filter((arg) => arg !== "--no-db");
  if (unknownArgs.length > 0) {
    console.error(`Unknown argument(s): ${unknownArgs.join(" ")}. Use --no-db to run only the no-database tests.`);
    process.exitCode = 1;
    return;
  }
  const noDb = args.includes("--no-db");

  console.log("NOTARI 2.0 — organizer access & privileged accounts tests");
  console.log(noDb ? "Mode: --no-db (Part A only; database tests skipped on purpose)" : "Mode: full (Part A + Part B; Part B must run)");
  await partA();
  const partAPassed = passed;
  const partAFailed = failed;

  let partBStatus: string;
  if (noDb) {
    partBStatus = "NOT RUN (skipped on purpose with --no-db; database behaviour is NOT verified by this run)";
  } else {
    const uri = process.env.MONGODB_URI;
    const problem = uri ? checkTestDatabase(uri) || checkTestEnvironment() : "MONGODB_URI not set";
    if (problem) {
      console.error(`\n❌ Part B (database) NOT RUN: ${problem}`);
      failed++;
      partBStatus = "NOT RUN, counted as a failure (database tests were required)";
    } else {
      try {
        await partB();
        if (passed + failed === partAPassed + partAFailed) {
          console.error("\n❌ Part B (database) ran no checks");
          failed++;
        }
      } catch (error) {
        console.error(`\n❌ Part B (database) did not complete: ${error instanceof Error ? error.message : String(error)}`);
        failed++;
      }
      partBStatus = `${passed - partAPassed} passed, ${failed - partAFailed} failed`;
    }
  }

  console.log(`\nPart A (no database): ${partAPassed} passed, ${partAFailed} failed`);
  console.log(`Part B (database):    ${partBStatus}`);
  console.log(`Result: ${passed} passed, ${failed} failed${noDb ? " (database tests NOT run: --no-db)" : ""}`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("Test run crashed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
