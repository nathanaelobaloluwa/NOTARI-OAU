import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { Otp } from "@/models/Otp";
import { OtpService } from "@/lib/auth/otp-service";
import { createChallengeToken, verifyChallengeToken } from "@/lib/auth/challenge-token";
import { isAccountEmailVerifiedOrLegacy } from "@/lib/auth/legacy-verification";

export const dynamic = "force-dynamic";

const updateEmailSchema = z.object({
  pendingVerificationToken: z.string().min(10, "Verification session token is required."),
  newEmail: z.string().email("Please enter a valid email address."),
});

/**
 * POST /api/auth/update-pending-email
 * Allows an unverified newly-registered user to correct an email typo
 * without creating duplicate accounts, using their signed pendingVerificationToken.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = updateEmailSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          message: parsed.error.errors[0]?.message || "Invalid email update request.",
        },
        { status: 400 }
      );
    }

    const tokenCheck = verifyChallengeToken(parsed.data.pendingVerificationToken);
    if (!tokenCheck.valid || !tokenCheck.userId || !tokenCheck.email) {
      return NextResponse.json(
        {
          success: false,
          message: "Your verification session expired. Please return to registration.",
        },
        { status: 401 }
      );
    }

    const oldEmail = tokenCheck.email.toLowerCase().trim();
    const normalizedNewEmail = parsed.data.newEmail.toLowerCase().trim();

    if (oldEmail === normalizedNewEmail) {
      return NextResponse.json(
        { success: false, message: "The new email address is the same as the current one." },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // Ensure target email is not already used by another account
    const existingTarget = await User.findOne({ email: normalizedNewEmail });
    if (existingTarget) {
      return NextResponse.json(
        {
          success: false,
          message: "An account with this email address already exists.",
        },
        { status: 409 }
      );
    }

    const user = await User.findById(tokenCheck.userId);
    if (!user || user.email !== oldEmail) {
      return NextResponse.json(
        { success: false, message: "Pending account not found." },
        { status: 404 }
      );
    }

    if (isAccountEmailVerifiedOrLegacy(user)) {
      return NextResponse.json(
        { success: false, message: "This account is already verified. Please log in." },
        { status: 400 }
      );
    }

    // Invalidate all prior OTPs for the old email
    await Otp.updateMany(
      { email: oldEmail, purpose: "registration", usedAt: null },
      { $set: { usedAt: new Date() } }
    );

    // Update user's email address
    user.email = normalizedNewEmail;
    await user.save();

    const ipAddress = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const userAgent = req.headers.get("user-agent") || "unknown";

    // Issue fresh OTP to corrected email
    const otpResult = await OtpService.createAndSendOtp({
      userId: user._id,
      email: normalizedNewEmail,
      name: user.name,
      purpose: "registration",
      ipAddress,
      userAgent,
    });

    const newPendingToken = createChallengeToken(user._id.toString(), normalizedNewEmail);

    return NextResponse.json(
      {
        success: otpResult.emailSent,
        email: normalizedNewEmail,
        emailSent: otpResult.emailSent,
        pendingVerificationToken: newPendingToken,
        cooldownRemaining: otpResult.cooldownRemaining ?? 0,
        deliveryError: otpResult.deliveryError,
        message: otpResult.emailSent
          ? `Verification code sent to ${OtpService.maskEmail(normalizedNewEmail)}.`
          : otpResult.message,
      },
      { status: otpResult.emailSent ? 200 : 502 }
    );
  } catch (err) {
    console.error("❌ Update pending email error:", err);
    return NextResponse.json(
      {
        success: false,
        message: "An unexpected error occurred while updating your email address.",
      },
      { status: 500 }
    );
  }
}
