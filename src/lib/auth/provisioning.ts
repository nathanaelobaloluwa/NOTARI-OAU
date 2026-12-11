/**
 * NOTARI 2.0 — Privileged Account Provisioning (Admin / Superadmin)
 *
 * Library used by the offline CLI `src/scripts/provision-account.ts`. There is
 * deliberately NO HTTP endpoint that calls this module.
 *
 * Guarantees:
 *  - Creates accounts only. Never updates, promotes, or re-passwords an existing
 *    account, whatever its role. An existing email is reported, not modified.
 *  - Passwords are validated for strength, hashed with bcrypt (same library and
 *    cost factor as registration) and never returned, logged or persisted in plaintext.
 *  - Duplicate creation is prevented by an existence check plus MongoDB's unique
 *    email index (handles concurrent runs).
 */

import bcrypt from "bcryptjs";
import { z } from "zod";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { USER_ROLES } from "@/constants/roles";

export const PRIVILEGED_ROLES = [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN] as const;
export type PrivilegedRole = (typeof PRIVILEGED_ROLES)[number];

/** Same bcrypt cost factor used by /api/auth/register. */
export const PROVISIONING_BCRYPT_ROUNDS = 12;

export const MIN_PRIVILEGED_PASSWORD_LENGTH = 12;

const COMMON_WEAK_FRAGMENTS = ["password", "notari", "admin", "qwerty", "123456", "letmein", "welcome"];

export function isPrivilegedRole(value: unknown): value is PrivilegedRole {
  return value === USER_ROLES.ADMIN || value === USER_ROLES.SUPERADMIN;
}

export function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

export function validateProvisioningEmail(email: string): string | null {
  const result = z.string().email().safeParse(normalizeEmail(email));
  return result.success ? null : "Please provide a valid email address.";
}

/**
 * Returns a list of unmet password requirements (empty when the password is strong).
 * The password itself is never included in any message.
 */
export function validatePrivilegedPassword(password: string, email: string): string[] {
  const problems: string[] = [];
  if (password.length < MIN_PRIVILEGED_PASSWORD_LENGTH) {
    problems.push(`at least ${MIN_PRIVILEGED_PASSWORD_LENGTH} characters`);
  }
  if (password.length > 128) problems.push("no more than 128 characters");
  if (!/[a-z]/.test(password)) problems.push("a lowercase letter");
  if (!/[A-Z]/.test(password)) problems.push("an uppercase letter");
  if (!/\d/.test(password)) problems.push("a number");
  if (!/[^A-Za-z0-9]/.test(password)) problems.push("a symbol");
  if (password !== password.trim()) problems.push("no leading or trailing spaces");

  const lower = password.toLowerCase();
  const localPart = normalizeEmail(email).split("@")[0] || "";
  if (localPart.length >= 3 && lower.includes(localPart)) {
    problems.push("must not contain the email address name");
  }
  if (COMMON_WEAK_FRAGMENTS.some((fragment) => lower.includes(fragment))) {
    problems.push(`must not contain common words (${COMMON_WEAK_FRAGMENTS.join(", ")})`);
  }
  if (/(.)\1{3,}/.test(password)) problems.push("must not repeat the same character 4+ times in a row");
  return problems;
}

export type ProvisionResult =
  | { status: "created"; userId: string; email: string; role: PrivilegedRole }
  | {
      status: "exists";
      email: string;
      existingRole: string;
      existingStatus: string;
    }
  | { status: "invalid"; problems: string[] }
  | { status: "superadmin_exists"; count: number }
  | { status: "password_reused" };

export interface ProvisionInput {
  role: PrivilegedRole;
  email: string;
  name: string;
  password: string;
  /** Required to create a superadmin when at least one superadmin already exists. */
  allowAdditionalSuperadmin?: boolean;
}

/**
 * Case-insensitive email match. The schema lowercases emails on save, but records
 * written outside Mongoose (imports, manual fixes) may not be, so duplicate
 * detection must not depend on stored casing.
 */
const CASE_INSENSITIVE = { locale: "en", strength: 2 } as const;

function findByEmailCaseInsensitive(email: string) {
  return User.findOne({ email: normalizeEmail(email) }).collation(CASE_INSENSITIVE);
}

/**
 * True when `password` already unlocks an existing Admin or Superadmin account.
 * Prevents one password being reused across privileged accounts (the Admin and
 * Superadmin must have separate passwords). Reads only; returns a boolean.
 */
export async function isPasswordUsedByPrivilegedAccount(password: string): Promise<boolean> {
  await connectToDatabase();
  const accounts = await User.find({ role: { $in: PRIVILEGED_ROLES } }).select("+password").lean();
  for (const account of accounts) {
    if (account.password && (await bcrypt.compare(password, account.password))) return true;
  }
  return false;
}

export async function countPrivilegedAccounts() {
  await connectToDatabase();
  const [admins, superadmins] = await Promise.all([
    User.countDocuments({ role: USER_ROLES.ADMIN }),
    User.countDocuments({ role: USER_ROLES.SUPERADMIN }),
  ]);
  return { admins, superadmins };
}

export async function listPrivilegedAccounts() {
  await connectToDatabase();
  return User.find({ role: { $in: PRIVILEGED_ROLES } })
    .select("name email role status isVerified createdAt lastLoginAt")
    .sort({ role: -1, createdAt: 1 })
    .lean();
}

/**
 * Creates a new Admin or Superadmin account. Never modifies an existing record.
 */
export async function provisionPrivilegedAccount(input: ProvisionInput): Promise<ProvisionResult> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();

  const problems: string[] = [];
  if (!isPrivilegedRole(input.role)) problems.push("Role must be 'admin' or 'superadmin'.");
  const emailProblem = validateProvisioningEmail(email);
  if (emailProblem) problems.push(emailProblem);
  if (name.length < 2 || name.length > 80) problems.push("Name must be between 2 and 80 characters.");
  const passwordProblems = validatePrivilegedPassword(input.password, email);
  if (passwordProblems.length > 0) {
    problems.push(`Password needs: ${passwordProblems.join("; ")}.`);
  }
  if (problems.length > 0) return { status: "invalid", problems };

  await connectToDatabase();

  const existing = await findByEmailCaseInsensitive(email).select("email role status").lean();
  if (existing) {
    return {
      status: "exists",
      email: existing.email,
      existingRole: existing.role,
      existingStatus: existing.status || "active",
    };
  }

  if (input.role === USER_ROLES.SUPERADMIN && !input.allowAdditionalSuperadmin) {
    const count = await User.countDocuments({ role: USER_ROLES.SUPERADMIN });
    if (count > 0) return { status: "superadmin_exists", count };
  }

  if (await isPasswordUsedByPrivilegedAccount(input.password)) {
    return { status: "password_reused" };
  }

  const passwordHash = await bcrypt.hash(input.password, PROVISIONING_BCRYPT_ROUNDS);
  const now = new Date();

  try {
    const created = await User.create({
      name,
      email,
      password: passwordHash,
      role: input.role,
      isOrganizer: false,
      isVerified: true,
      emailVerifiedAt: now,
      status: "active",
    });
    return { status: "created", userId: created._id.toString(), email, role: input.role };
  } catch (error) {
    // Unique index race: another process created this email between check and insert.
    if ((error as { code?: number })?.code === 11000) {
      const raced = await findByEmailCaseInsensitive(email).select("role status").lean();
      return {
        status: "exists",
        email,
        existingRole: raced?.role || "unknown",
        existingStatus: raced?.status || "active",
      };
    }
    throw error;
  }
}

/**
 * Confirms the stored record is a bcrypt hash that verifies against the supplied
 * password and carries the expected role. Returns booleans only, never the hash.
 */
export async function verifyProvisionedAccount(email: string, password: string, role: PrivilegedRole) {
  await connectToDatabase();
  const user = await findByEmailCaseInsensitive(email).select("+password role status isVerified").lean();
  if (!user?.password) return { found: false, hashed: false, passwordMatches: false, roleMatches: false, active: false };
  return {
    found: true,
    hashed: /^\$2[aby]\$\d{2}\$/.test(user.password) && user.password !== password,
    passwordMatches: await bcrypt.compare(password, user.password),
    roleMatches: user.role === role,
    active: user.status !== "suspended" && user.isVerified === true,
  };
}
