/**
 * NOTARI 2.0 — Legacy Account Verification Compatibility
 *
 * Accounts created prior to the introduction of mandatory registration email
 * verification (2026-11-26T00:00:00.000Z) are grandfathered as email-verified
 * so existing students, organizers, and administrators are never forced to
 * re-verify their initial email ownership.
 */

export const EMAIL_VERIFICATION_CUTOFF = new Date(
  process.env.EMAIL_VERIFICATION_CUTOFF_ISO || "2026-11-26T00:00:00.000Z"
);

/**
 * Determines whether an account is verified or eligible as a legacy pre-cutoff account.
 * Never grants verification to accounts created on or after the cutoff date.
 */
export function isAccountEmailVerifiedOrLegacy(user: {
  isVerified?: boolean;
  createdAt?: Date | string | null;
}): boolean {
  if (user.isVerified === true) {
    return true;
  }

  if (!user.createdAt) {
    return false;
  }

  const createdTime = new Date(user.createdAt).getTime();
  if (Number.isNaN(createdTime)) {
    return false;
  }

  return createdTime < EMAIL_VERIFICATION_CUTOFF.getTime();
}
