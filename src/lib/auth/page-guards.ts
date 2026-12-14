import { redirect } from "next/navigation";
import {
  requireAdmin,
  requireSuperadmin,
  requireApprovedOrganizer,
  AuthenticatedUser,
  AuthorizationError,
  ForbiddenError,
  OrganizerAccessError,
} from "./rbac";

/**
 * Server-component guards for privileged portal pages.
 *
 * Middleware only sees the JWT, whose role is fixed at sign-in. These guards
 * re-check role and suspension in MongoDB on every server render, so a demoted
 * or suspended account cannot keep viewing privileged pages with an old session.
 *
 * Failures go to /session-ended (outside the middleware matcher), which signs the
 * stale session out. Redirecting straight to /login/* would loop, because the
 * middleware bounces signed-in users away from the login pages.
 */
export async function guardAdminPage(): Promise<AuthenticatedUser> {
  let user: AuthenticatedUser | null = null;
  try {
    user = await requireAdmin();
  } catch {
    // fall through to redirect (redirect() must not run inside try/catch)
  }
  if (!user) redirect("/session-ended?portal=admin");
  return user;
}

export async function guardSuperadminPage(): Promise<AuthenticatedUser> {
  let user: AuthenticatedUser | null = null;
  try {
    user = await requireSuperadmin();
  } catch {
    // fall through to redirect
  }
  if (!user) redirect("/session-ended?portal=superadmin");
  return user;
}

/**
 * Organizer portal guard. Decides from MongoDB (approved OrganizerProfile,
 * organizer capability, active account), never from the session flag.
 *  - not signed in            → /login
 *  - suspended / old session  → /session-ended (signs the session out)
 *  - not an approved organizer → /student with an explanation
 */
export async function guardOrganizerPage(): Promise<AuthenticatedUser> {
  let user: AuthenticatedUser | null = null;
  let failure: unknown = null;
  try {
    user = await requireApprovedOrganizer();
  } catch (error) {
    failure = error;
  }
  if (user) return user;
  const destination = organizerGuardRedirect(failure);
  if (!destination) throw failure; // unexpected (e.g. database down): error page, not a redirect
  redirect(destination);
}

/** Where a failed organizer-portal check sends the browser. */
export function organizerGuardRedirect(failure: unknown): string | null {
  if (failure instanceof AuthorizationError) return "/login?callbackUrl=/organizer";
  if (
    failure instanceof OrganizerAccessError &&
    (failure.reason === "account_suspended" || failure.reason === "session_outdated" || failure.reason === "account_not_found")
  ) {
    return "/session-ended";
  }
  // Legacy organizer-role accounts can't open /student (the middleware would send
  // them straight back to /organizer), so they get a page outside the middleware.
  if (failure instanceof OrganizerAccessError && failure.reason === "organizer_role_not_approved") {
    return "/organizer-access";
  }
  if (failure instanceof OrganizerAccessError) return "/student?organizer=not-approved";
  // Other permission failures (e.g. an Admin session whose role changed).
  if (failure instanceof ForbiddenError) return "/session-ended";
  return null;
}
