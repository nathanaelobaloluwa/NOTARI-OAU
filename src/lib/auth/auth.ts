import NextAuth, { CredentialsSignin, NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { authConfig } from "./auth.config";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User, IUserDocument } from "@/models/User";
import { LoginPortal, LOGIN_PORTALS, PORTAL_ALLOWED_ROLES, UserRole, parseLoginPortal } from "@/constants/roles";
import { isEligibleOrganizer } from "@/lib/auth/organizer-eligibility";

/** How often (ms) a session's role/organizer claims are re-read from MongoDB. */
export const SESSION_CLAIMS_REFRESH_MS = 60 * 1000;

/**
 * Current authorization claims for a session, read from MongoDB. Returns null
 * when the session must end: account deleted or suspended, Admin access
 * revoked, or sessionVersion changed (suspension/revocation/role change).
 */
export async function loadSessionClaims(userId: string, sessionVersion: number) {
  await connectToDatabase();
  const user = await User.findById(userId).select("role status sessionVersion adminAccessRevokedAt").lean();
  if (!user || user.status === "suspended" || user.adminAccessRevokedAt) return null;
  if ((user.sessionVersion || 0) !== sessionVersion) return null;
  return {
    role: user.role as UserRole,
    isOrganizer: await isEligibleOrganizer(userId),
  };
}

type NodeJwtCallback = NonNullable<NonNullable<NextAuthConfig["callbacks"]>["jwt"]>;

/**
 * Node-runtime JWT callback (the edge middleware uses authConfig's version,
 * which cannot reach MongoDB). Re-reads role and organizer eligibility from
 * the database at most every SESSION_CLAIMS_REFRESH_MS, or immediately on
 * session.update(). The refreshed cookie is written whenever the browser
 * fetches /api/auth/session (page load, tab focus, update()), so the
 * middleware sees current claims too. The sessionVersion claim is never
 * refreshed: a mismatch ends the session instead.
 */
export const nodeJwtCallback: NodeJwtCallback = async (params) => {
  const token = await authConfig.callbacks!.jwt!(params);
  if (!token) return token;
  if (params.user) {
    token.claimsCheckedAt = Date.now();
    return token;
  }
  const userId = (token.id as string) || token.sub;
  if (!userId) return token;
  const due =
    params.trigger === "update" ||
    !token.claimsCheckedAt ||
    Date.now() - Number(token.claimsCheckedAt) > SESSION_CLAIMS_REFRESH_MS;
  if (!due) return token;

  let claims;
  try {
    claims = await loadSessionClaims(userId, Number(token.sessionVersion || 0));
  } catch (error) {
    // Database unavailable: keep the current claims. Privileged routes still
    // re-verify against the database and fail closed on their own.
    console.error("Session claims refresh failed:", (error as Error)?.message);
    return token;
  }
  if (!claims) return null; // ends the session
  token.role = claims.role;
  token.isOrganizer = claims.isOrganizer;
  token.claimsCheckedAt = Date.now();
  return token;
};

// Pre-computed bcrypt hash of a random value. Compared against when no account
// matches, so response timing does not reveal whether an email is registered.
const DUMMY_PASSWORD_HASH = "$2b$12$5.f2drP8kK4ryuu4uY.lsewT4g4Zqttl5lkbJH418Ga4Fv5/JvVGC";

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
    // Organizer access comes from the full DB eligibility check (approved profile,
    // active account), not just the isOrganizer flag.
    isOrganizer: await isEligibleOrganizer(user._id.toString()),
    sessionVersion: user.sessionVersion || 0,
    image: servedImage,
  };
}

/**
 * Core login logic: email + password only, with no OTP challenge and no email
 * verification requirement. Every active account whose role matches the portal
 * authenticates in one step.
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

  // Email verification is not required to sign in (see registration-policy.ts).
  // `isVerified` only records whether email ownership was ever proven; it does
  // not gate access, and sign-in never modifies it.

  return recordLoginAndBuildSessionUser(user, req);
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    jwt: nodeJwtCallback,
  },
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        portal: { label: "Portal", type: "text" },
      },
      async authorize(credentials, req) {
        if (!credentials) return null;

        const email = String(credentials.email || "").toLowerCase().trim();
        const password = credentials.password ? String(credentials.password) : undefined;

        await connectToDatabase();

        // Email + password only. No OTP challenge and no email-verification gate.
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
