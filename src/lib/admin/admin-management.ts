/**
 * NOTARI 2.0 — Admin Management (Superadmin Console)
 *
 * Invitation-based Admin onboarding plus suspend / reactivate / revoke, with an
 * audit trail. Every mutating operation re-verifies in MongoDB that the actor is
 * an active Superadmin whose session is still current; callers cannot skip it.
 *
 * Security properties:
 *  - Invitation tokens: 256-bit random, only their SHA-256 hash is stored,
 *    single-use (hash removed atomically on acceptance), expire after
 *    INVITATION_TTL_HOURS, and re-sending rotates the token.
 *  - Resend limits, a per-day invitation cap and a resend cooldown.
 *  - Existing accounts are never converted to Admin. Inviting an address that
 *    already has an account produces an invitation that looks the same in the
 *    console but has no usable token, so the console does not reveal which
 *    addresses have accounts.
 *  - Nothing here can create or modify a Superadmin.
 *  - Suspending or revoking increments User.sessionVersion, which invalidates
 *    all of that Admin's existing sessions at every privileged server check.
 *  - Passwords and raw tokens are never logged, stored or returned.
 */

import crypto from "crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { AdminInvitation, ADMIN_INVITATION_STATUS } from "@/models/AdminInvitation";
import { AdminAuditLog, ADMIN_AUDIT_ACTIONS, AdminAuditAction } from "@/models/AdminAuditLog";
import { USER_ROLES } from "@/constants/roles";
import { verifyRoleInDb, ForbiddenError } from "@/lib/auth/rbac";
import {
  normalizeEmail,
  validateProvisioningEmail,
  validatePrivilegedPassword,
  PROVISIONING_BCRYPT_ROUNDS,
} from "@/lib/auth/provisioning";
import { sendEmail } from "@/lib/email/client";
import {
  renderAdminInvitationEmail,
  renderAdminInvitationExistingAccountEmail,
} from "@/lib/email/templates/admin-templates";

export const INVITATION_TTL_HOURS = 48;
/** Initial send plus up to three resends. */
export const MAX_INVITATION_SENDS = 4;
export const RESEND_COOLDOWN_MS = 2 * 60 * 1000;
export const MAX_INVITATIONS_PER_DAY = 20;

const CASE_INSENSITIVE = { locale: "en", strength: 2 } as const;

export class AdminManagementError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "AdminManagementError";
  }
}

/** The authenticated caller, as established from their session. */
export interface Actor {
  id: string;
  sessionVersion?: number;
  ipAddress?: string;
}

export const INVALID_INVITATION_MESSAGE =
  "This invitation link is invalid, has already been used, or has expired. Ask the platform owner for a new invitation.";

// ───────────────────────────── helpers ─────────────────────────────

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function generateInvitationToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString("base64url");
  return { raw, hash: hashInvitationToken(raw) };
}

function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL || process.env.AUTH_URL || "http://localhost:3000").replace(/\/+$/, "");
}

function invitationExpiry(from = new Date()): Date {
  return new Date(from.getTime() + INVITATION_TTL_HOURS * 60 * 60 * 1000);
}

function isValidObjectId(id: string): boolean {
  return typeof id === "string" && mongoose.Types.ObjectId.isValid(id);
}

async function emailHasAccount(email: string): Promise<boolean> {
  const existing = await User.findOne({ email: normalizeEmail(email) })
    .collation(CASE_INSENSITIVE)
    .select("_id")
    .lean();
  return Boolean(existing);
}

/**
 * Re-verifies in MongoDB that the actor is an active Superadmin with a current
 * session. Throws ForbiddenError otherwise (including for Admins).
 */
async function requireSuperadminActor(actor: Actor) {
  if (!actor?.id || !isValidObjectId(actor.id)) throw new ForbiddenError("Superadmin access required.");
  await verifyRoleInDb(actor.id, [USER_ROLES.SUPERADMIN], actor.sessionVersion ?? 0);
  const user = await User.findById(actor.id).select("email role").lean();
  if (!user) throw new ForbiddenError("Superadmin access required.");
  return { id: actor.id, email: user.email, role: user.role };
}

export async function recordAdminAudit(entry: {
  action: AdminAuditAction;
  actor?: { id: string; email?: string; role?: string } | null;
  targetType: "user" | "invitation";
  targetId?: string | mongoose.Types.ObjectId;
  targetEmail?: string;
  details?: Record<string, string | number | boolean | null>;
  ipAddress?: string;
}) {
  await AdminAuditLog.create({
    action: entry.action,
    actorId: entry.actor?.id,
    actorEmail: entry.actor?.email,
    actorRole: entry.actor?.role,
    targetType: entry.targetType,
    targetId: entry.targetId,
    targetEmail: entry.targetEmail,
    details: entry.details,
    ipAddress: entry.ipAddress?.slice(0, 64),
  });
}

async function deliverInvitationEmail(params: {
  email: string;
  name: string;
  rawToken: string | null;
}): Promise<boolean> {
  const message = params.rawToken
    ? renderAdminInvitationEmail({
        name: params.name,
        // Token travels in the URL fragment, which browsers never send to the server,
        // so it cannot appear in hosting or proxy request logs.
        acceptUrl: `${appBaseUrl()}/accept-invitation#token=${encodeURIComponent(params.rawToken)}`,
        expiresHours: INVITATION_TTL_HOURS,
      })
    : renderAdminInvitationExistingAccountEmail({ name: params.name });
  try {
    const result = await sendEmail({ to: params.email, ...message });
    return result.success;
  } catch {
    return false;
  }
}

// ───────────────────────────── invitations ─────────────────────────────

export interface CreateInvitationResult {
  invitationId: string;
  expiresAt: Date;
  emailSent: boolean;
}

export async function createAdminInvitation(
  actor: Actor,
  input: { name: string; email: string }
): Promise<CreateInvitationResult> {
  const name = String(input?.name || "").trim();
  const email = normalizeEmail(String(input?.email || ""));
  if (name.length < 2 || name.length > 80) {
    throw new AdminManagementError("Full name must be between 2 and 80 characters.");
  }
  if (validateProvisioningEmail(email)) {
    throw new AdminManagementError("Please enter a valid email address.");
  }

  await connectToDatabase();
  const superadmin = await requireSuperadminActor(actor);

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recent = await AdminInvitation.countDocuments({ invitedBy: superadmin.id, createdAt: { $gte: since } });
  if (recent >= MAX_INVITATIONS_PER_DAY) {
    throw new AdminManagementError("Daily invitation limit reached. Try again tomorrow.", 429);
  }

  const pending = await AdminInvitation.findOne({
    email,
    status: ADMIN_INVITATION_STATUS.PENDING,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (pending) {
    throw new AdminManagementError(
      "An invitation to this address is already pending. Resend or cancel it instead.",
      409
    );
  }

  const deliverable = !(await emailHasAccount(email));
  const token = deliverable ? generateInvitationToken() : null;
  const now = new Date();

  const invitation = await AdminInvitation.create({
    email,
    name,
    tokenHash: token?.hash,
    deliverable,
    status: ADMIN_INVITATION_STATUS.PENDING,
    expiresAt: invitationExpiry(now),
    invitedBy: superadmin.id,
    sendCount: 1,
    lastSentAt: now,
  });

  const emailSent = await deliverInvitationEmail({ email, name, rawToken: token?.raw ?? null });

  await recordAdminAudit({
    action: ADMIN_AUDIT_ACTIONS.INVITATION_CREATED,
    actor: superadmin,
    targetType: "invitation",
    targetId: invitation._id,
    targetEmail: email,
    details: { emailSent },
    ipAddress: actor.ipAddress,
  });

  return { invitationId: invitation._id.toString(), expiresAt: invitation.expiresAt, emailSent };
}

export async function resendAdminInvitation(actor: Actor, invitationId: string) {
  if (!isValidObjectId(invitationId)) throw new AdminManagementError("Invitation not found.", 404);
  await connectToDatabase();
  const superadmin = await requireSuperadminActor(actor);

  const invitation = await AdminInvitation.findById(invitationId).select("+deliverable");
  if (!invitation || invitation.status !== ADMIN_INVITATION_STATUS.PENDING) {
    throw new AdminManagementError("Only pending invitations can be re-sent.", 409);
  }
  if (invitation.sendCount >= MAX_INVITATION_SENDS) {
    throw new AdminManagementError(
      "This invitation has reached its resend limit. Cancel it and create a new invitation if needed.",
      429
    );
  }
  if (Date.now() - invitation.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
    throw new AdminManagementError("Please wait a couple of minutes before re-sending.", 429);
  }

  // The address may have registered since the original invitation.
  if (invitation.deliverable && (await emailHasAccount(invitation.email))) {
    invitation.deliverable = false;
  }
  const token = invitation.deliverable ? generateInvitationToken() : null;
  const now = new Date();
  invitation.tokenHash = token?.hash; // rotating the hash invalidates the previous link
  invitation.expiresAt = invitationExpiry(now);
  invitation.sendCount += 1;
  invitation.lastSentAt = now;
  if (!token) invitation.set("tokenHash", undefined);
  await invitation.save();

  const emailSent = await deliverInvitationEmail({
    email: invitation.email,
    name: invitation.name,
    rawToken: token?.raw ?? null,
  });

  await recordAdminAudit({
    action: ADMIN_AUDIT_ACTIONS.INVITATION_RESENT,
    actor: superadmin,
    targetType: "invitation",
    targetId: invitation._id,
    targetEmail: invitation.email,
    details: { emailSent, sendCount: invitation.sendCount },
    ipAddress: actor.ipAddress,
  });

  return { expiresAt: invitation.expiresAt, emailSent, sendsRemaining: MAX_INVITATION_SENDS - invitation.sendCount };
}

export async function cancelAdminInvitation(actor: Actor, invitationId: string) {
  if (!isValidObjectId(invitationId)) throw new AdminManagementError("Invitation not found.", 404);
  await connectToDatabase();
  const superadmin = await requireSuperadminActor(actor);

  const invitation = await AdminInvitation.findOneAndUpdate(
    { _id: invitationId, status: ADMIN_INVITATION_STATUS.PENDING },
    {
      $set: { status: ADMIN_INVITATION_STATUS.CANCELLED, cancelledAt: new Date(), cancelledBy: superadmin.id },
      $unset: { tokenHash: "" },
    },
    { new: true }
  ).lean();
  if (!invitation) throw new AdminManagementError("Only pending invitations can be cancelled.", 409);

  await recordAdminAudit({
    action: ADMIN_AUDIT_ACTIONS.INVITATION_CANCELLED,
    actor: superadmin,
    targetType: "invitation",
    targetId: invitation._id,
    targetEmail: invitation.email,
    ipAddress: actor.ipAddress,
  });
}

/** Public: resolves a raw token to the invitee's name and email, or null. */
export async function getInvitationByToken(rawToken: string): Promise<{ name: string; email: string } | null> {
  if (typeof rawToken !== "string" || rawToken.length < 20 || rawToken.length > 200) return null;
  await connectToDatabase();
  const invitation = await AdminInvitation.findOne({
    tokenHash: hashInvitationToken(rawToken),
    status: ADMIN_INVITATION_STATUS.PENDING,
    deliverable: true,
    expiresAt: { $gt: new Date() },
  }).lean();
  return invitation ? { name: invitation.name, email: invitation.email } : null;
}

export type AcceptInvitationResult =
  | { status: "accepted"; email: string }
  | { status: "invalid" }
  | { status: "weak_password"; problems: string[] };

/**
 * Public: the invitee sets their own password. The token is consumed atomically,
 * so it can be used at most once even under concurrent requests.
 */
export async function acceptAdminInvitation(input: {
  token: string;
  password: string;
  ipAddress?: string;
}): Promise<AcceptInvitationResult> {
  const preview = await getInvitationByToken(input?.token);
  if (!preview) return { status: "invalid" };

  const password = typeof input.password === "string" ? input.password : "";
  const problems = validatePrivilegedPassword(password, preview.email);
  if (problems.length > 0) return { status: "weak_password", problems }; // token not consumed

  const tokenHash = hashInvitationToken(input.token);
  const now = new Date();
  const claimed = await AdminInvitation.findOneAndUpdate(
    { tokenHash, status: ADMIN_INVITATION_STATUS.PENDING, deliverable: true, expiresAt: { $gt: now } },
    { $set: { status: ADMIN_INVITATION_STATUS.ACCEPTED, acceptedAt: now }, $unset: { tokenHash: "" } },
    { new: true }
  );
  if (!claimed) return { status: "invalid" };

  const cancelClaim = async () => {
    await AdminInvitation.updateOne(
      { _id: claimed._id },
      { $set: { status: ADMIN_INVITATION_STATUS.CANCELLED, cancelledAt: new Date() }, $unset: { acceptedAt: "" } }
    );
  };

  // The inviting Superadmin must still be an active Superadmin.
  const inviter = await User.findById(claimed.invitedBy).select("role status").lean();
  if (!inviter || inviter.role !== USER_ROLES.SUPERADMIN || inviter.status === "suspended") {
    await cancelClaim();
    return { status: "invalid" };
  }
  if (await emailHasAccount(claimed.email)) {
    await cancelClaim();
    return { status: "invalid" };
  }

  let createdId: mongoose.Types.ObjectId;
  try {
    const created = await User.create({
      name: claimed.name,
      email: claimed.email,
      password: await bcrypt.hash(password, PROVISIONING_BCRYPT_ROUNDS),
      role: USER_ROLES.ADMIN,
      isOrganizer: false,
      isVerified: true,
      emailVerifiedAt: now,
      status: "active",
      sessionVersion: 0,
      invitedBy: claimed.invitedBy,
    });
    createdId = created._id as mongoose.Types.ObjectId;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      await cancelClaim();
      return { status: "invalid" };
    }
    throw error;
  }

  await AdminInvitation.updateOne({ _id: claimed._id }, { $set: { acceptedUserId: createdId } });
  await recordAdminAudit({
    action: ADMIN_AUDIT_ACTIONS.INVITATION_ACCEPTED,
    actor: { id: createdId.toString(), email: claimed.email, role: USER_ROLES.ADMIN },
    targetType: "invitation",
    targetId: claimed._id,
    targetEmail: claimed.email,
    ipAddress: input.ipAddress,
  });

  return { status: "accepted", email: claimed.email };
}

// ───────────────────────────── admin accounts ─────────────────────────────

export type AdminAccessAction = "suspend" | "reactivate" | "revoke";

export async function updateAdminAccess(actor: Actor, targetUserId: string, action: AdminAccessAction) {
  if (!["suspend", "reactivate", "revoke"].includes(action)) {
    throw new AdminManagementError("Unknown action.");
  }
  if (!isValidObjectId(targetUserId)) throw new AdminManagementError("Administrator not found.", 404);
  await connectToDatabase();
  const superadmin = await requireSuperadminActor(actor);

  // Only role=admin accounts are managed here: never Superadmins, students or organizers.
  const target = await User.findOne({ _id: targetUserId, role: USER_ROLES.ADMIN })
    .select("email status adminAccessRevokedAt")
    .lean();
  if (!target) throw new AdminManagementError("Administrator not found.", 404);
  if (target.adminAccessRevokedAt) {
    throw new AdminManagementError("This Administrator's access was revoked and cannot be changed.", 409);
  }

  const base = { _id: targetUserId, role: USER_ROLES.ADMIN, adminAccessRevokedAt: { $exists: false } };
  let result;
  let auditAction: AdminAuditAction;
  if (action === "suspend") {
    result = await User.updateOne(
      { ...base, status: { $ne: "suspended" } },
      { $set: { status: "suspended" }, $inc: { sessionVersion: 1 } }
    );
    auditAction = ADMIN_AUDIT_ACTIONS.ADMIN_SUSPENDED;
  } else if (action === "reactivate") {
    // sessionVersion stays incremented: sessions from before the suspension stay invalid.
    result = await User.updateOne(
      { ...base, status: "suspended" },
      { $set: { status: "active" }, $inc: { sessionVersion: 1 } }
    );
    auditAction = ADMIN_AUDIT_ACTIONS.ADMIN_REACTIVATED;
  } else {
    result = await User.updateOne(base, {
      $set: { status: "suspended", adminAccessRevokedAt: new Date(), adminAccessRevokedBy: superadmin.id },
      $inc: { sessionVersion: 1 },
    });
    auditAction = ADMIN_AUDIT_ACTIONS.ADMIN_REVOKED;
  }

  if (result.modifiedCount !== 1) {
    throw new AdminManagementError(
      action === "suspend"
        ? "This Administrator is already suspended."
        : action === "reactivate"
          ? "This Administrator is not suspended."
          : "This Administrator's access could not be revoked.",
      409
    );
  }

  await recordAdminAudit({
    action: auditAction,
    actor: superadmin,
    targetType: "user",
    targetId: targetUserId,
    targetEmail: target.email,
    ipAddress: actor.ipAddress,
  });
}

// ───────────────────────────── overview ─────────────────────────────

export async function getAdminManagementOverview(actor: Actor) {
  await connectToDatabase();
  await requireSuperadminActor(actor);
  const now = new Date();

  const [admins, invitations, activity] = await Promise.all([
    User.find({ role: USER_ROLES.ADMIN })
      .select("name email status lastLoginAt createdAt adminAccessRevokedAt invitedBy")
      .sort({ createdAt: -1 })
      .lean(),
    AdminInvitation.find({})
      .select("name email status expiresAt sendCount lastSentAt createdAt acceptedAt cancelledAt")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
    AdminAuditLog.find({})
      .select("action actorEmail actorRole targetType targetEmail details createdAt")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
  ]);

  return {
    admins: admins.map((a) => ({
      id: String(a._id),
      name: a.name,
      email: a.email,
      status: a.adminAccessRevokedAt ? "revoked" : a.status === "suspended" ? "suspended" : "active",
      lastLoginAt: a.lastLoginAt || null,
      createdAt: a.createdAt,
      invited: Boolean(a.invitedBy),
    })),
    invitations: invitations.map((i) => ({
      id: String(i._id),
      name: i.name,
      email: i.email,
      status:
        i.status === ADMIN_INVITATION_STATUS.PENDING && i.expiresAt <= now ? "expired" : i.status,
      expiresAt: i.expiresAt,
      sendCount: i.sendCount,
      sendsRemaining: Math.max(0, MAX_INVITATION_SENDS - i.sendCount),
      lastSentAt: i.lastSentAt,
      createdAt: i.createdAt,
    })),
    activity: activity.map((e) => ({
      id: String(e._id),
      action: e.action,
      actorEmail: e.actorEmail || null,
      actorRole: e.actorRole || null,
      targetType: e.targetType,
      targetEmail: e.targetEmail || null,
      details: e.details || null,
      createdAt: e.createdAt,
    })),
  };
}
