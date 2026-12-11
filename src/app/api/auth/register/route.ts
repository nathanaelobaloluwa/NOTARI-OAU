import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { registerSchema } from "@/validators/auth";
import { apiSuccess, apiError, handleApiError } from "@/lib/utils/api-response";
import { USER_ROLES } from "@/constants/roles";
import { normalizeFaculty } from "@/constants/oau";
import { consumeRateLimit, requestIp } from "@/lib/security/rate-limit";
import {
  REGISTRATION_RATE_LIMIT,
  REGISTRATION_WINDOW_MS,
  REGISTRATION_SUCCESS_MESSAGE,
} from "@/lib/auth/registration-policy";

/**
 * POST /api/auth/register
 *
 * Public registration, strictly for student accounts (organizer access is
 * granted later through the reviewed organizer application).
 *
 * Email verification is currently NOT required: the account is created active
 * and can sign in immediately. Its email is recorded as unverified
 * (isVerified: false, no emailVerifiedAt) because ownership was not proven.
 * No email is sent and no verification code is created.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    // The schema fixes role to "student"; any other requested role is rejected.
    const validated = registerSchema.parse(body);

    const normalizedEmail = validated.email.toLowerCase().trim();
    const normalizedMatric = validated.matricNumber
      ? validated.matricNumber.toUpperCase().trim()
      : undefined;

    const limit = await consumeRateLimit(
      `register:${requestIp(request.headers)}`,
      REGISTRATION_RATE_LIMIT,
      REGISTRATION_WINDOW_MS
    );
    if (!limit.allowed) {
      return apiError("Too many registration attempts from this network. Please try again later.", 429);
    }

    await connectToDatabase();

    // 1. Any existing account owns its email. Existing records are never
    //    updated here (no "resume registration"), so an account's password can't
    //    be replaced by someone re-registering its address.
    const existingEmail = await User.findOne({ email: normalizedEmail })
      .collation({ locale: "en", strength: 2 })
      .select("_id")
      .lean();
    if (existingEmail) {
      return apiError(
        "An account with this email address already exists. Please sign in instead.",
        409
      );
    }

    // 2. Prevent duplicate matriculation numbers.
    if (normalizedMatric) {
      const existingMatric = await User.findOne({ matricNumber: normalizedMatric }).select("_id").lean();
      if (existingMatric) {
        return apiError("A student with this matriculation number is already registered.", 409);
      }
    }

    // 3. Hash password securely using bcryptjs (12 salt rounds).
    const hashedPassword = await bcrypt.hash(validated.password, 12);

    // 4. Create the active student account. Email ownership is NOT verified.
    const user = await User.create({
      name: validated.name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role: USER_ROLES.STUDENT,
      isOrganizer: false,
      matricNumber: normalizedMatric,
      faculty: normalizeFaculty(validated.faculty),
      department: validated.department?.trim() || undefined,
      isVerified: false,
      status: "active",
    });

    return apiSuccess(
      {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        emailVerified: false,
        loginPath: "/login",
        createdAt: user.createdAt,
      },
      REGISTRATION_SUCCESS_MESSAGE,
      201
    );
  } catch (error: unknown) {
    // MongoDB duplicate key error (code 11000) for concurrent registrations.
    const mongoError = error as { code?: number; keyPattern?: Record<string, number> };
    if (mongoError?.code === 11000) {
      if (mongoError.keyPattern?.matricNumber) {
        return apiError("A student with this matriculation number is already registered.", 409);
      }
      return apiError("An account with this email address already exists. Please sign in instead.", 409);
    }
    return handleApiError(error);
  }
}
