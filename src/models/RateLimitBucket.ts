import mongoose, { Schema, Document, Model } from "mongoose";

/**
 * Fixed-window counter used for abuse protection on public endpoints.
 * Stored in MongoDB so limits hold across serverless instances. Documents
 * expire automatically shortly after their window ends (TTL index).
 * Keys are hashed, so raw IP addresses are not stored.
 */
export interface IRateLimitBucketDocument extends Document {
  key: string;
  windowStart: Date;
  count: number;
  expiresAt: Date;
}

const RateLimitBucketSchema = new Schema<IRateLimitBucketDocument>({
  key: { type: String, required: true },
  windowStart: { type: Date, required: true },
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});

RateLimitBucketSchema.index({ key: 1, windowStart: 1 }, { unique: true });
RateLimitBucketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitBucket: Model<IRateLimitBucketDocument> =
  mongoose.models.RateLimitBucket ||
  mongoose.model<IRateLimitBucketDocument>("RateLimitBucket", RateLimitBucketSchema);
