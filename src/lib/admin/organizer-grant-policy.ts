import { USER_ROLES } from "@/constants/roles";

/**
 * Organizer access is granted ONLY by approving an organizer application
 * (POST /api/admin/organizers/applications/[id]/review), which also creates the
 * approved OrganizerProfile that organizer eligibility requires. Direct user
 * edits may remove organizer access but never grant it, so no account can end
 * up with organizer privileges and no approved profile.
 */
export const ORGANIZER_GRANT_REFUSED_MESSAGE =
  "Organizer access can only be granted by approving the user's organizer application in Admin → Approvals.";

/** True when a direct user update would give the target organizer access it doesn't already have. */
export function isDirectOrganizerGrant(
  target: { role?: string | null; isOrganizer?: boolean | null },
  update: { role?: unknown; isOrganizer?: unknown }
): boolean {
  const gainsRole = update.role === USER_ROLES.ORGANIZER && target.role !== USER_ROLES.ORGANIZER;
  const gainsFlag = update.isOrganizer !== undefined && Boolean(update.isOrganizer) && !target.isOrganizer;
  return gainsRole || gainsFlag;
}
