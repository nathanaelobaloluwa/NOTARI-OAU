import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { OtpService } from "@/lib/auth/otp-service";
import { createChallengeToken } from "@/lib/auth/challenge-token";
import {
  isAccountEmailVerifiedOrLegacy,
  isPreVerificationLegacyAccount,
} from "@/lib/auth/legacy-verification";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/login-challenge
 * Validates credentials against MongoDB, then branches on server-trusted account history:
 *  - Legacy accounts (created before EMAIL_VERIFICATION_CUTOFF, per the immutable `createdAt`
 *    record in MongoDB) are exempt from both the initial registration email verification AND
 *    the newer login OTP challenge. They complete authentication immediately.
 *  - Accounts created on/after the cutoff must complete registration email verification once,
 *    then pass the standard 6-digit login OTP challenge on every sign-in.
 * The legacy/new distinction is never taken from the request body or frontend state — it is
 * derived solely from each user's stored `createdAt` timestamp.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json(
        { success: false, message: "Email and password are required." },
        { status: 400 }
      );
    }

    const normalizedEmail = String(email).toLowerCase().trim();

    await connectToDatabase();

    // Query user with password hash explicitly selected
    const user = await User.findOne({ email: normalizedEmail }).select("+password");

    if (!user || !user.password) {
      return NextResponse.json(
        { success: false, message: "Invalid email or password. Please verify your credentials." },
        { status: 401 }
      );
    }

    // Guard against suspended accounts
    if (user.status === "suspended") {
      return NextResponse.json(
        {
          success: false,
          message: "Your university account has been suspended. Please contact NOTARI administration.",
        },
        { status: 403 }
      );
    }

    // Verify submitted password against stored bcrypt hash
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return NextResponse.json(
        { success: false, message: "Invalid email or password. Please verify your credentials." },
        { status: 401 }
      );
    }

    const ipAddress = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const userAgent = req.headers.get("user-agent") || "unknown";

    // 1. Legacy accounts (created before the email verification cutoff, per trusted DB
    // createdAt): complete authentication immediately. No registration verification
    // screen, no login OTP challenge — this account predates both requirements.
    if (isPreVerificationLegacyAccount(user)) {
      if (!user.isVerified) {
        user.isVerified = true;
        await user.save();
      }

      const directLoginToken = createChallengeToken(user._id.toString(), normalizedEmail);

      return NextResponse.json({
        success: true,
        directLogin: true,
        directLoginToken,
        email: normalizedEmail,
        role: user.role,
        message: "Credentials verified. Signing you in...",
      });
    }

    // 2. Newly registered accounts (post-cutoff): enforce initial registration email verification
    if (!isAccountEmailVerifiedOrLegacy(user)) {
      const regOtpResult = await OtpService.createAndSendOtp({
        userId: user._id,
        email: normalizedEmail,
        name: user.name,
        purpose: "registration",
        ipAddress,
        userAgent,
      });

      return NextResponse.json(
        {
          success: false,
          requireVerification: true,
          email: normalizedEmail,
          deliveryError: regOtpResult.deliveryError,
          message: regOtpResult.deliveryError
            ? "Your email address is not yet verified, and we encountered an issue sending the verification code."
            : "Your email address is not yet verified. A 6-digit verification code has been sent to your inbox.",
        },
        { status: 403 }
      );
    }

    // Issue 6-digit login OTP
    const otpResult = await OtpService.createAndSendOtp({
      userId: user._id,
      email: normalizedEmail,
      name: user.name,
      purpose: "login",
      ipAddress,
      userAgent,
    });

    if (otpResult.rateLimited) {
      return NextResponse.json(
        {
          success: false,
          message: otpResult.message,
        },
        { status: 429 }
      );
    }

    if (!otpResult.success && otpResult.deliveryError) {
      return NextResponse.json(
        {
          success: false,
          emailSent: false,
          message: "We could not send your sign-in verification email right now. Please try again.",
          deliveryError: otpResult.deliveryError,
        },
        { status: 502 }
      );
    }

    // Generate signed HMAC challenge token for Step 2
    const challengeToken = createChallengeToken(user._id.toString(), normalizedEmail);

    return NextResponse.json({
      success: true,
      requireOtp: true,
      challengeToken,
      email: OtpService.maskEmail(normalizedEmail),
      rawEmail: normalizedEmail,
      cooldownRemaining: otpResult.cooldownRemaining ?? 60,
      message: otpResult.message || "A 6-digit login verification code has been sent to your email.",
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("❌ Login challenge error:", errorMsg);
    return NextResponse.json(
      { success: false, message: "An unexpected error occurred during login. Please try again." },
      { status: 500 }
    );
  }
}
