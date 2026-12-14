import { auth } from "./auth";
import { UserRole, USER_ROLES, isAdminRole } from "@/constants/roles";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { OrganizerProfile, IOrganizerProfileDocument } from "@/models/OrganizerProfile";
import { getOrganizerEligibility, OrganizerIneligibleReason } from "@/lib/auth/organizer-eligibility";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isOrganizer?: boolean;
  /** Copy of User.sessionVersion taken at sign-in (0 for sessions issued before it existed). */
  sessionVersion?: number;
}

export class AuthorizationError extends Error {
  constructor(message = "Authentication required. Please log in.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Access denied. Insufficient permissions.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * Ensures user is authenticated on the server side
 */
export async function requireAuth(): Promise<AuthenticatedUser> {
  let session;
  try {
    session = await auth();
  } catch {
    throw new AuthorizationError("Authentication required. Please log in.");
  }

  if (!session?.user?.id) {
    throw new AuthorizationError("Authentication required. Please log in.");
  }

  const role = ((session.user as { role?: string }).role as UserRole) || USER_ROLES.STUDENT;
  const isOrganizer = Boolean(
    (session.user as { isOrganizer?: boolean }).isOrganizer || role === USER_ROLES.ORGANIZER
  );

  return {
    id: session.user.id,
    name: session.user.name || "User",
    email: session.user.email || "",
    role,
    isOrganizer,
    sessionVersion: Number((session.user as { sessionVersion?: number }).sessionVersion || 0),
  };
}

/**
 * Requires specific user role(s)
 */
export async function requireRole(allowedRoles: UserRole[]): Promise<AuthenticatedUser> {
  const user = await requireAuth();

  if (!allowedRoles.includes(user.role)) {
    throw new ForbiddenError(
      `Access denied. Required role: ${allowedRoles.join(" or ")}. Your role: ${user.role}`
    );
  }

  return user;
}

/**
 * Re-checks the session user's role and status against MongoDB so that a
 * demoted or suspended account cannot keep privileged access via a stale JWT.
 */
async function requireDbVerifiedRole(allowedRoles: UserRole[]): Promise<AuthenticatedUser> {
  const user = await requireRole(allowedRoles);
  const role = await verifyRoleInDb(user.id, allowedRoles, user.sessionVersion ?? 0);
  return { ...user, role };
}

/**
 * Database half of the privileged-role check: throws ForbiddenError unless the
 * user exists, is not suspended and currently holds one of `allowedRoles` in
 * MongoDB. Returns the role read from the database (never from the JWT).
 *
 * When `sessionVersion` is given (the copy stored in the caller's JWT), it must
 * match the database value: suspending or revoking access increments it, so
 * every session issued before that change is rejected, even after reactivation.
 */
export async function verifyRoleInDb(
  userId: string,
  allowedRoles: UserRole[],
  sessionVersion?: number
): Promise<UserRole> {
  await connectToDatabase();
  const dbUser = await User.findById(userId).select("role status sessionVersion adminAccessRevokedAt").lean();

  if (!dbUser || dbUser.status === "suspended" || dbUser.adminAccessRevokedAt) {
    throw new ForbiddenError("Access denied. This account is not active.");
  }
  if (sessionVersion !== undefined && (dbUser.sessionVersion || 0) !== sessionVersion) {
    throw new ForbiddenError("Access denied. This session is no longer valid. Please sign in again.");
  }
  if (!allowedRoles.includes(dbUser.role as UserRole)) {
    throw new ForbiddenError("Access denied. Insufficient permissions.");
  }
  return dbUser.role as UserRole;
}

/**
 * Boolean form of the database check used by routes that build their own
 * error responses: true only for an active Admin or Superadmin account.
 */
export async function isActiveAdminInDb(userId: string, sessionVersion?: number): Promise<boolean> {
  try {
    const role = await verifyRoleInDb(userId, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], sessionVersion);
    return isAdminRole(role);
  } catch (error) {
    if (error instanceof ForbiddenError) return false;
    throw error;
  }
}

/**
 * Requires Admin Portal permissions (Admin or Superadmin), verified against the database.
 */
export async function requireAdmin(): Promise<AuthenticatedUser> {
  return requireDbVerifiedRole([USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN]);
}

/**
 * Requires Superadmin permissions, verified against the database.
 */
export async function requireSuperadmin(): Promise<AuthenticatedUser> {
  return requireDbVerifiedRole([USER_ROLES.SUPERADMIN]);
}

/**
 * Thrown when an account may not use organizer features. `reason` explains why
 * (not approved, suspended, outdated session, ...), so pages can show guidance.
 */
export class OrganizerAccessError extends ForbiddenError {
  constructor(public readonly reason: OrganizerIneligibleReason) {
    super(
      reason === "account_suspended"
        ? "Access denied. This account is suspended."
        : reason === "session_outdated"
          ? "Access denied. This session is no longer valid. Please sign in again."
          : "Access denied: Your organizer accreditation is not currently approved in the system."
    );
    this.name = "OrganizerAccessError";
  }
}

/**
 * Requires organizer access. Same rules as requireApprovedOrganizer: decided
 * from MongoDB, never from the session's organizer flag.
 */
export async function requireOrganizer(): Promise<AuthenticatedUser> {
  return requireApprovedOrganizer();
}

/**
 * Requires organizer access confirmed against MongoDB on every call:
 *  - Admins/Superadmins keep their oversight access, after a DB role check.
 *  - Everyone else must be an active, approved organizer right now
 *    (see getOrganizerEligibility). The JWT's organizer flag is never trusted,
 *    so a newly approved organizer is not blocked by an old session and a
 *    suspended or de-accredited one cannot continue with one.
 * Returns the user with their approved OrganizerProfile.
 */
export async function requireApprovedOrganizer(): Promise<
  AuthenticatedUser & { organizerProfile?: IOrganizerProfileDocument }
> {
  return authorizeOrganizerSession(await requireAuth());
}

/**
 * The database half of requireApprovedOrganizer, for a session user that has
 * already been read. Exported so tests can exercise the exact same decision.
 */
export async function authorizeOrganizerSession(
  user: AuthenticatedUser
): Promise<AuthenticatedUser & { organizerProfile?: IOrganizerProfileDocument }> {
  if (isAdminRole(user.role)) {
    const role = await verifyRoleInDb(user.id, [USER_ROLES.ADMIN, USER_ROLES.SUPERADMIN], user.sessionVersion ?? 0);
    await connectToDatabase();
    const profile = await OrganizerProfile.findOne({ userId: user.id });
    return { ...user, role, organizerProfile: profile || undefined };
  }

  const eligibility = await getOrganizerEligibility(user.id, user.sessionVersion ?? 0);
  if (!eligibility.eligible) {
    throw new OrganizerAccessError(eligibility.reason);
  }
  return { ...user, isOrganizer: true, organizerProfile: eligibility.profile };
}

/**
 * Requires Student permissions
 */
export async function requireStudent(): Promise<AuthenticatedUser> {
  return requireRole([USER_ROLES.STUDENT]);
}

/**
 * Checks whether user owns a resource or is a Superadmin
 */
export function checkResourceOwnership(
  user: AuthenticatedUser,
  resourceOwnerId: string
): boolean {
  if (isAdminRole(user.role)) {
    return true;
  }
  return user.id === resourceOwnerId;
}
