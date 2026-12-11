import mongoose, { Schema, Document, Model } from "mongoose";

export const ADMIN_INVITATION_STATUS = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  CANCELLED: "cancelled",
} as const;

export type AdminInvitationStatus =
  (typeof ADMIN_INVITATION_STATUS)[keyof typeof ADMIN_INVITATION_STATUS];

/**
 * A Superadmin-issued invitation to create an Admin account.
 *
 * Only a SHA-256 hash of the invitation token is stored; the raw token exists
 * only in the email sent to the invitee. Tokens are single-use (the hash is
 * removed when the invitation is accepted, cancelled or re-sent) and expire.
 */
export interface IAdminInvitationDocument extends Document {
  email: string;
  name: string;
  tokenHash?: string;
  /**
   * False when the address already belongs to a NOTARI account. Such invitations
   * look identical in the console (so the console does not reveal which addresses
   * have accounts) but carry no usable token and can never be accepted.
   */
  deliverable: boolean;
  status: AdminInvitationStatus;
  expiresAt: Date;
  invitedBy: mongoose.Types.ObjectId;
  sendCount: number;
  lastSentAt: Date;
  acceptedAt?: Date;
  acceptedUserId?: mongoose.Types.ObjectId;
  cancelledAt?: Date;
  cancelledBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const AdminInvitationSchema = new Schema<IAdminInvitationDocument>(
  {
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    tokenHash: { type: String, select: false, index: { unique: true, sparse: true } },
    deliverable: { type: Boolean, required: true, select: false },
    status: {
      type: String,
      enum: Object.values(ADMIN_INVITATION_STATUS),
      default: ADMIN_INVITATION_STATUS.PENDING,
      index: true,
    },
    expiresAt: { type: Date, required: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sendCount: { type: Number, default: 1 },
    lastSentAt: { type: Date, required: true },
    acceptedAt: { type: Date },
    acceptedUserId: { type: Schema.Types.ObjectId, ref: "User" },
    cancelledAt: { type: Date },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

export const AdminInvitation: Model<IAdminInvitationDocument> =
  mongoose.models.AdminInvitation ||
  mongoose.model<IAdminInvitationDocument>("AdminInvitation", AdminInvitationSchema);
