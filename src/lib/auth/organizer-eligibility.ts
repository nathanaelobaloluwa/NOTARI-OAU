/**
 * NOTARI 2.0 — Organizer eligibility (single source of truth)
 *
 * An account may use the Organizer portal and organizer APIs only when, in
 * MongoDB right now:
 *   1. the user exists and is not suspended,
 *   2. it holds organizer capability (`isOrganizer: true`, set when an Admin or
 *      Superadmin approves its organizer application, or the legacy
 *      `role: "organizer"`), and is not an Admin/Superadmin account, and
 *   3. it has an OrganizerProfile with status "approved".
 *
 * Approval never changes the account's role: an approved student keeps
 * `role: "student"` and gains organizer capability alongside it.
 */

import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { OrganizerProfile, IOrganizerProfileDocument } from "@/models/OrganizerProfile";
import { OrganizerApplication } from "@/models/OrganizerApplication";
import { USER_ROLES, ORGANIZER_STATUS, isAdminRole } from "@/constants/roles";

export type OrganizerIneligibleReason =
  | "account_not_found"
  | "account_suspended"
  | "session_outdated"
  | "staff_account"
  | "not_approved"
  /** Legacy `role: "organizer"` account with no approved OrganizerProfile. */
  | "organizer_role_not_approved";

export type OrganizerEligibility =
  | { eligible: true; profile: IOrganizerProfileDocument }
  | { eligible: false; reason: OrganizerIneligibleReason };

/**
 * Checks organizer eligibility in MongoDB. When `sessionVersion` is given (the
 * copy in the caller's JWT), a mismatch means the session was invalidated.
 */
export async function getOrganizerEligibility(
  userId: string,
  sessionVersion?: number
): Promise<OrganizerEligibility> {
  await connectToDatabase();
  const user = await User.findById(userId).select("role isOrganizer status sessionVersion").lean();
  if (!user) return { eligible: false, reason: "account_not_found" };
  if (user.status === "suspended") return { eligible: false, reason: "account_suspended" };
  if (sessionVersion !== undefined && (user.sessionVersion || 0) !== sessionVersion) {
    return { eligible: false, reason: "session_outdated" };
  }
  if (isAdminRole(user.role)) return { eligible: false, reason: "staff_account" };

  const hasCapability = Boolean(user.isOrganizer || user.role === USER_ROLES.ORGANIZER);
  // Accounts with the legacy organizer role cannot use the Student Dashboard,
  // so they get their own reason (and their own explanation page).
  const notApproved: OrganizerIneligibleReason =
    user.role === USER_ROLES.ORGANIZER ? "organizer_role_not_approved" : "not_approved";
  if (!hasCapability) return { eligible: false, reason: notApproved };

  const profile = await OrganizerProfile.findOne({ userId, status: ORGANIZER_STATUS.APPROVED });
  if (!profile) return { eligible: false, reason: notApproved };

  return { eligible: true, profile };
}

/** Boolean form, for building session claims. */
export async function isEligibleOrganizer(userId: string): Promise<boolean> {
  return (await getOrganizerEligibility(userId)).eligible;
}

export type OrganizerApplicationState = "none" | "pending" | "changes_requested" | "rejected" | "approved";

/** Latest organizer application state, used to explain why access is not granted. */
export async function getLatestOrganizerApplicationState(userId: string): Promise<OrganizerApplicationState> {
  await connectToDatabase();
  const latest = await OrganizerApplication.findOne({ userId }).sort({ createdAt: -1 }).select("status").lean();
  return (latest?.status as OrganizerApplicationState) || "none";
}

export const ORGANIZER_ACCESS_EXPLANATIONS: Record<OrganizerApplicationState, string> = {
  none: "Your account isn't an approved organizer yet. Submit an organizer application to request access.",
  pending: "Your organizer application is being reviewed. You'll get Organizer Dashboard access once an administrator approves it.",
  changes_requested: "An administrator asked for changes to your organizer application. Update it to continue the review.",
  rejected: "Your organizer application wasn't approved. See the reviewer's reason on your application page.",
  approved:
    "Your organizer application was approved, but your organizer access isn't active right now. Contact NOTARI administration.",
};
