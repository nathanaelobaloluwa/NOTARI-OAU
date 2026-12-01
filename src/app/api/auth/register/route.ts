import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { registerSchema } from "@/validators/auth";
import { apiSuccess, apiError, handleApiError } from "@/lib/utils/api-response";
import { USER_ROLES } from "@/constants/roles";
import { normalizeFaculty } from "@/constants/oau";
import { OtpService } from "@/lib/auth/otp-service";
import { isAccountEmailVerifiedOrLegacy } from "@/lib/auth/legacy-verification";
import { createChallengeToken } from "@/lib/auth/challenge-token";

/**
 * POST /api/auth/register
 * Public registration endpoint strictly for student accounts.
 * Validates with Zod, hashes passwords with bcrypt, normalizes emails,
 * handles returning unverified registrations cleanly without duplicates,
 * and dispatches a 6-digit verification code via Resend.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const validated = registerSchema.parse(body);

    const normalizedEmail = validated.email.toLowerCase().trim();
    const normalizedMatric = validated.matricNumber
      ? validated.matricNumber.toUpperCase().trim()
      : undefined;

    await connectToDatabase();

    // 1. Check for existing email registration
    const existingEmail = await User.findOne({ email: normalizedEmail });
    if (existingEmail && isAccountEmailVerifiedOrLegacy(existingEmail)) {
      return apiError(
        "An account with this email address already exists. Please log in instead.",
        409
      );
    }

    // 2. Prevent duplicate matriculation numbers (excluding current unverified pending account if resuming)
    if (normalizedMatric) {
      const existingMatric = await User.findOne({
        matricNumber: normalizedMatric,
        ...(existingEmail ? { _id: { $ne: existingEmail._id } } : {}),
      });
      if (existingMatric) {
        return apiError(
          "A student with this matriculation number is already registered.",
          409
        );
      }
    }

    // 3. Hash password securely using bcryptjs (12 salt rounds)
    const hashedPassword = await bcrypt.hash(validated.password, 12);

    // 4. Create new unverified student or update existing unverified pending registration
    let targetUser = existingEmail;
    if (targetUser) {
      targetUser.name = validated.name.trim();
      targetUser.password = hashedPassword;
      if (normalizedMatric) targetUser.matricNumber = normalizedMatric;
      if (validated.faculty) targetUser.faculty = normalizeFaculty(validated.faculty);
      if (validated.department?.trim()) targetUser.department = validated.department.trim();
      await targetUser.save();
    } else {
      targetUser = await User.create({
        name: validated.name.trim(),
        email: normalizedEmail,
        password: hashedPassword,
        role: USER_ROLES.STUDENT,
        matricNumber: normalizedMatric,
        faculty: normalizeFaculty(validated.faculty),
        department: validated.department?.trim() || undefined,
        isVerified: false,
      });
    }

    // 5. Generate and dispatch secure 6-digit registration OTP
    const ipAddress = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const userAgent = request.headers.get("user-agent") || "unknown";

    const otpResult = await OtpService.createAndSendOtp({
      userId: targetUser._id,
      email: normalizedEmail,
      name: targetUser.name,
      purpose: "registration",
      ipAddress,
      userAgent,
    });

    const pendingVerificationToken = createChallengeToken(
      targetUser._id.toString(),
      normalizedEmail
    );

    // 6. Return response instructing user to verify their email (never expose OTP code)
    return apiSuccess(
      {
        id: targetUser._id.toString(),
        name: targetUser.name,
        email: targetUser.email,
        role: targetUser.role,
        matricNumber: targetUser.matricNumber,
        faculty: targetUser.faculty,
        department: targetUser.department,
        isVerified: false,
        requireVerification: true,
        emailSent: otpResult.emailSent,
        cooldownRemaining: otpResult.cooldownRemaining ?? 0,
        deliveryError: otpResult.deliveryError,
        pendingVerificationToken,
        createdAt: targetUser.createdAt,
      },
      otpResult.emailSent
        ? "Account registered! A 6-digit verification code has been sent to your email address."
        : "Account registered, but we could not deliver the verification email right now. Please retry on the next screen.",
      201
    );
  } catch (error: unknown) {
    // Handle MongoDB duplicate key error (code 11000) for race conditions
    const mongoError = error as { code?: number; keyPattern?: Record<string, number> };
    if (mongoError?.code === 11000) {
      if (mongoError.keyPattern?.matricNumber) {
        return apiError("A student with this matriculation number is already registered.", 409);
      }
      return apiError("An account with this email address already exists. Please log in instead.", 409);
    }
    return handleApiError(error);
  }
}
