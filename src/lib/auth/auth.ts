import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { authConfig } from "./auth.config";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User, IUserDocument } from "@/models/User";
import { OtpService } from "@/lib/auth/otp-service";
import { verifyChallengeToken } from "@/lib/auth/challenge-token";
import {
  isAccountEmailVerifiedOrLegacy,
  isPreVerificationLegacyAccount,
} from "@/lib/auth/legacy-verification";
import { LoginPortal, LOGIN_PORTALS, PORTAL_ALLOWED_ROLES, UserRole, parseLoginPortal } from "@/constants/roles";

// Pre-computed bcrypt hash of a random value. Compared against when no account
// matches, so response timing does not reveal whether an email is registered.
const DUMMY_PASSWORD_HASH = "$2b$12$5.f2drP8kK4ryuu4uY.lsewT4g4Zqttl5lkbJH418Ga4Fv5/JvVGC";

/**
 * Thrown when credentials are valid but the account's registration email has not
 * been verified yet (and the account is not a pre-cutoff legacy account). The
 * `code` surfaces through NextAuth's client-side `signIn()` result so the login
 * page can redirect to /verify-email without a second server round trip.
 */
export class EmailNotVerifiedError extends CredentialsSignin {
  code = "EmailNotVerified";
}

/** Thrown when credentials are valid but the account has been suspended. */
export class AccountSuspendedError extends CredentialsSignin {
  code = "AccountSuspended";
}

/**
 * Thrown when valid credentials are used on a login portal that does not serve
 * the account's role (e.g. an Admin signing in on the Superadmin portal). Only
 * raised after the password is verified, so it never reveals account existence.
 */
export class WrongPortalError extends CredentialsSignin {
  code = "WrongPortal";
}

function parseDevice(userAgent: string): string {
  if (!userAgent || userAgent === "unknown") return "Web Browser";
  if (/mobile|android|iphone|ipad/i.test(userAgent)) {
    if (/iphone/i.test(userAgent)) return "iPhone (Mobile)";
    if (/ipad/i.test(userAgent)) return "iPad (Tablet)";
    if (/android/i.test(userAgent)) return "Android Device";
    return "Mobile Browser";
  }
  if (/macintosh|mac os x/i.test(userAgent)) return "Mac (Desktop)";
  if (/windows/i.test(userAgent)) return "Windows (Desktop)";
  if (/linux/i.test(userAgent)) return "Linux (Desktop)";
  return "Desktop Browser";
}

type MinimalRequest = { headers?: { get?: (k: string) => string | null } } | undefined;

/**
 * Records a login activity entry (audit trail) and returns the session user
 * payload expected by the jwt() callback.
 */
async function recordLoginAndBuildSessionUser(user: IUserDocument, req: MinimalRequest) {
  const userAgent = req?.headers?.get?.("user-agent") || "unknown";
  const ipAddress = req?.headers?.get?.("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const device = parseDevice(userAgent);

  user.lastLoginAt = new Date();
  user.recentLogins = user.recentLogins || [];
  user.recentLogins.unshift({
    timestamp: new Date(),
    ipAddress,
    userAgent: userAgent.slice(0, 200),
    device,
  });
  user.recentLogins = user.recentLogins.slice(0, 10);
  await user.save();

  const rawImg = user.image || user.profilePhotoUrl;
  const servedImage =
    rawImg && !rawImg.startsWith("data:")
      ? rawImg
      : rawImg
        ? `/api/user/profile-photo?userId=${user._id.toString()}`
        : undefined;

  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    isOrganizer: Boolean(user.isOrganizer || user.role === "organizer"),
    sessionVersion: user.sessionVersion || 0,
    image: servedImage,
  };
}

/**
 * Core normal-login logic: email + password only, no OTP challenge. Legacy
 * (pre-cutoff) accounts and already-verified accounts authenticate in one step.
 * Exported directly so it can be exercised in tests without going through a
 * fake HTTP request — this is the exact function the Credentials provider calls.
 */
export async function authenticateWithPassword(
  email: string,
  password: string,
  req?: MinimalRequest,
  portal: LoginPortal = LOGIN_PORTALS.MEMBER
) {
  const normalizedEmail = email.toLowerCase().trim();
  await connectToDatabase();

  const user = await User.findOne({ email: normalizedEmail }).select("+password");
  if (!user || !user.password) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw new CredentialsSignin();
  }

  const isPasswordValid = await bcrypt.compare(password, user.password);
  if (!isPasswordValid) {
    throw new CredentialsSignin();
  }

  if (user.status === "suspended") {
    throw new AccountSuspendedError();
  }

  // Each login portal only serves specific roles; role comes from the database.
  if (!PORTAL_ALLOWED_ROLES[portal].includes(user.role as UserRole)) {
    throw new WrongPortalError();
  }

  // Legacy accounts (created before the email verification cutoff) are
  // grandfathered from the initial registration verification requirement.
  if (!user.isVerified && isPreVerificationLegacyAccount(user)) {
    user.isVerified = true;
  }

  if (!isAccountEmailVerifiedOrLegacy(user)) {
    try {
      await OtpService.createAndSendOtp({
        userId: user._id,
        email: normalizedEmail,
        name: user.name,
        purpose: "registration",
      });
    } catch (err) {
      console.error("❌ Failed to dispatch registration verification code:", err);
    }
    throw new EmailNotVerifiedError();
  }

  return recordLoginAndBuildSessionUser(user, req);
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        autoLoginToken: { label: "Auto Login Token", type: "text" },
        portal: { label: "Portal", type: "text" },
      },
      async authorize(credentials, req) {
        if (!credentials) return null;

        const email = String(credentials.email || "").toLowerCase().trim();
        const autoLoginToken = credentials.autoLoginToken
          ? String(credentials.autoLoginToken).trim()
          : undefined;
        const password = credentials.password ? String(credentials.password) : undefined;

        await connectToDatabase();

        // 0. Direct auto-login immediately after a successful registration email
        // verification (frictionless onboarding — distinct from normal login).
        if (autoLoginToken) {
          const tokenCheck = verifyChallengeToken(autoLoginToken);
          if (!tokenCheck.valid || !tokenCheck.email) {
            console.warn("🔒 Auto-login token invalid or expired during authorize.");
            return null;
          }

          const targetEmail = tokenCheck.email.toLowerCase().trim();
          const user = await User.findOne({ email: targetEmail });
          if (!user || user.status === "suspended" || !user.isVerified) {
            console.warn(`🔒 Auto-login rejected for ${targetEmail}: account suspended or unverified.`);
            return null;
          }
          // Post-registration auto-login is a member-portal flow only. Staff accounts
          // must always sign in through their own portal with a password.
          if (!PORTAL_ALLOWED_ROLES[LOGIN_PORTALS.MEMBER].includes(user.role)) {
            console.warn("🔒 Auto-login rejected: not a member-portal account.");
            return null;
          }

          return recordLoginAndBuildSessionUser(user, req);
        }

        // 1. Normal email + password login. No OTP challenge.
        if (email && password) {
          return authenticateWithPassword(email, password, req, parseLoginPortal(credentials.portal));
        }

        return null;
      },
    }),
  ],
  session: { strategy: "jwt" },
  secret: process.env.AUTH_SECRET || "scaffold_auth_secret_minimum_32_characters",
});
