/**
 * NOTARI 2.0 — Registration policy
 *
 * Email verification is temporarily NOT required to register or sign in
 * (no verified sending domain is configured). New accounts are created active
 * with `isVerified: false` / no `emailVerifiedAt`, which accurately records that
 * email ownership has not been proven. Nothing in authentication gates on it.
 *
 * To restore mandatory verification later, revert the change that introduced
 * this file; the OTP service (src/lib/auth/otp-service.ts) is kept intact.
 */

/** Registration attempts allowed per client IP per hour (campus networks share IPs). */
export const REGISTRATION_RATE_LIMIT = 20;
export const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;

export const REGISTRATION_SUCCESS_MESSAGE =
  "Your NOTARI account has been created successfully. You can now sign in.";

export const EMAIL_VERIFICATION_RETIRED_MESSAGE =
  "Email verification is not required for NOTARI accounts at the moment. Please sign in with your email and password.";
