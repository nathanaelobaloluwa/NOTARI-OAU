import { redirect } from "next/navigation";
import { requireAdmin, requireSuperadmin, AuthenticatedUser } from "./rbac";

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
