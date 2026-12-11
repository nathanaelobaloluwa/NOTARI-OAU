import { NextResponse } from "next/server";
import { EMAIL_VERIFICATION_RETIRED_MESSAGE } from "@/lib/auth/registration-policy";

/**
 * POST /api/auth/verify-registration-otp — retired.
 *
 * Registration email verification is currently not required (see
 * src/lib/auth/registration-policy.ts). This endpoint no longer sends codes,
 * verifies codes, issues auto-login tokens or changes any account. It answers
 * 410 Gone so older clients get a clear message instead of an error.
 */
export async function POST() {
  return NextResponse.json(
    { success: false, message: EMAIL_VERIFICATION_RETIRED_MESSAGE, loginPath: "/login" },
    { status: 410 }
  );
}
