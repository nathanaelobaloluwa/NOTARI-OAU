import mongoose, { Schema, Document, Model } from "mongoose";

export const ADMIN_AUDIT_ACTIONS = {
  INVITATION_CREATED: "admin_invitation_created",
  INVITATION_RESENT: "admin_invitation_resent",
  INVITATION_CANCELLED: "admin_invitation_cancelled",
  INVITATION_ACCEPTED: "admin_invitation_accepted",
  ADMIN_SUSPENDED: "admin_suspended",
  ADMIN_REACTIVATED: "admin_reactivated",
  ADMIN_REVOKED: "admin_access_revoked",
  USER_ROLE_CHANGED: "user_role_changed",
  USER_STATUS_CHANGED: "user_status_changed",
  USER_ORGANIZER_FLAG_CHANGED: "user_organizer_flag_changed",
} as const;

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[keyof typeof ADMIN_AUDIT_ACTIONS];

/**
 * Append-only record of privileged account-management actions: who did what,
 * to whom, and when. Never stores passwords, tokens or other secrets.
 */
export interface IAdminAuditLogDocument extends Document {
  action: AdminAuditAction;
  actorId?: mongoose.Types.ObjectId;
  actorEmail?: string;
  actorRole?: string;
  targetType: "user" | "invitation";
  targetId?: mongoose.Types.ObjectId;
  targetEmail?: string;
  details?: Record<string, string | number | boolean | null>;
  ipAddress?: string;
  createdAt: Date;
}

const AdminAuditLogSchema = new Schema<IAdminAuditLogDocument>(
  {
    action: { type: String, enum: Object.values(ADMIN_AUDIT_ACTIONS), required: true, index: true },
    actorId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    actorEmail: { type: String, lowercase: true, trim: true },
    actorRole: { type: String },
    targetType: { type: String, enum: ["user", "invitation"], required: true },
    targetId: { type: Schema.Types.ObjectId, index: true },
    targetEmail: { type: String, lowercase: true, trim: true },
    details: { type: Schema.Types.Mixed },
    ipAddress: { type: String, trim: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

AdminAuditLogSchema.index({ createdAt: -1 });

export const AdminAuditLog: Model<IAdminAuditLogDocument> =
  mongoose.models.AdminAuditLog ||
  mongoose.model<IAdminAuditLogDocument>("AdminAuditLog", AdminAuditLogSchema);
