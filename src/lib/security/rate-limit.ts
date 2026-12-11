import crypto from "crypto";
import { connectToDatabase } from "@/lib/database/mongoose";
import { RateLimitBucket } from "@/models/RateLimitBucket";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Atomically counts one attempt for `key` in the current fixed window and
 * reports whether it is within `limit`. The key is hashed before storage.
 */
export async function consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  await connectToDatabase();
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const hashedKey = crypto.createHash("sha256").update(key).digest("hex");

  const increment = () =>
    RateLimitBucket.findOneAndUpdate(
      { key: hashedKey, windowStart },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart.getTime() + windowMs * 2) } },
      { upsert: true, new: true }
    ).lean();

  let bucket;
  try {
    bucket = await increment();
  } catch (error) {
    // Two concurrent first requests can race on the upsert; the retry hits the existing document.
    if ((error as { code?: number })?.code !== 11000) throw error;
    bucket = await increment();
  }

  const count = bucket?.count ?? 1;
  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: Math.ceil((windowStart.getTime() + windowMs - now) / 1000),
  };
}

/** Best-effort client IP from the proxy header set by the hosting platform. */
export function requestIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}
