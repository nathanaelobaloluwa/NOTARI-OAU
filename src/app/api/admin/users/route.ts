import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { USER_ROLES, UserRole } from "@/constants/roles";
import { requireSuperadmin, AuthorizationError, ForbiddenError } from "@/lib/auth/rbac";
import { recordAdminAudit } from "@/lib/admin/admin-management";
import { isDirectOrganizerGrant, ORGANIZER_GRANT_REFUSED_MESSAGE } from "@/lib/admin/organizer-grant-policy";
import { ADMIN_AUDIT_ACTIONS } from "@/models/AdminAuditLog";

/**
 * Roles a Superadmin may assign through this API. Neither privileged role is
 * assignable here: Admin access is granted only through invitation-based Admin
 * Management (audited, user sets their own password), and Superadmin accounts
 * only through the offline provisioning script. Existing accounts are never
 * promoted to a privileged role over HTTP.
 */
const ASSIGNABLE_ROLES: readonly UserRole[] = [USER_ROLES.STUDENT, USER_ROLES.ORGANIZER];

function authFailure(error: unknown) {
  if (error instanceof AuthorizationError) {
    return NextResponse.json({ success: false, message: error.message }, { status: 401 });
  }
  if (error instanceof ForbiddenError) {
    return NextResponse.json(
      { success: false, message: "Forbidden. Superadmin access required." },
      { status: 403 }
    );
  }
  return null;
}

export async function GET(req: NextRequest) {
  try {
    try {
      await requireSuperadmin();
    } catch (error) {
      const res = authFailure(error);
      if (res) return res;
      throw error;
    }

    await connectToDatabase();
    const { searchParams } = new URL(req.url);

    const search = searchParams.get("search")?.trim() || "";
    const roleFilter = searchParams.get("role")?.trim() || "";
    const statusFilter = searchParams.get("status")?.trim() || "";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)));
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(escaped, "i");
      query.$or = [
        { name: searchRegex },
        { email: searchRegex },
        { matricNumber: searchRegex },
        { faculty: searchRegex },
        { department: searchRegex },
      ];
    }

    if (roleFilter && roleFilter !== "all") {
      query.role = roleFilter;
    }

    if (statusFilter && statusFilter !== "all") {
      query.status = statusFilter;
    }

    const [users, total] = await Promise.all([
      User.find(query)
        .select("-password -passwordResetToken -passwordResetExpires")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(query),
    ]);

    return NextResponse.json({
      success: true,
      users,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("❌ Admin users API error:", error);
    return NextResponse.json(
      { success: false, message: "Failed to retrieve users." },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    let currentUserId: string;
    let currentUser: { id: string; email: string; role: string };
    try {
      const me = await requireSuperadmin();
      currentUserId = me.id;
      currentUser = { id: me.id, email: me.email, role: me.role };
    } catch (error) {
      const res = authFailure(error);
      if (res) return res;
      throw error;
    }

    const body = await req.json().catch(() => ({}));
    const { userId, role, status, isOrganizer } = body;

    if (!userId || typeof userId !== "string") {
      return NextResponse.json(
        { success: false, message: "Valid target userId is required." },
        { status: 400 }
      );
    }

    // Guard: Superadmin cannot demote or suspend themselves
    if (userId === currentUserId) {
      return NextResponse.json(
        { success: false, message: "You cannot modify your own administrative role or status." },
        { status: 400 }
      );
    }

    await connectToDatabase();
    const targetUser = await User.findById(userId);

    if (!targetUser) {
      return NextResponse.json(
        { success: false, message: "Target user not found." },
        { status: 404 }
      );
    }

    // Superadmin accounts are managed only via offline provisioning tooling.
    if (targetUser.role === USER_ROLES.SUPERADMIN) {
      return NextResponse.json(
        {
          success: false,
          message: "Superadmin accounts cannot be modified from the console.",
        },
        { status: 403 }
      );
    }

    // Administrator accounts are managed only in Admin Management (suspend,
    // reactivate, revoke) so every change is audited and sessions are revoked.
    if (targetUser.role === USER_ROLES.ADMIN) {
      return NextResponse.json(
        {
          success: false,
          message: "Administrator accounts are managed in Superadmin Console → Admin Management.",
        },
        { status: 403 }
      );
    }

    // Organizer access comes only from an approved organizer application (which
    // creates the approved OrganizerProfile). This endpoint can remove it, never grant it.
    if (isDirectOrganizerGrant(targetUser, { role, isOrganizer })) {
      return NextResponse.json({ success: false, message: ORGANIZER_GRANT_REFUSED_MESSAGE }, { status: 400 });
    }

    const before = {
      role: targetUser.role,
      status: targetUser.status || "active",
      isOrganizer: Boolean(targetUser.isOrganizer),
    };

    if (role !== undefined) {
      if (!ASSIGNABLE_ROLES.includes(role)) {
        return NextResponse.json(
          { success: false, message: `Invalid role. Must be one of: ${ASSIGNABLE_ROLES.join(", ")}` },
          { status: 400 }
        );
      }
      targetUser.role = role;
    }

    if (status !== undefined) {
      if (status !== "active" && status !== "suspended") {
        return NextResponse.json(
          { success: false, message: "Invalid status. Must be 'active' or 'suspended'." },
          { status: 400 }
        );
      }
      targetUser.status = status;
    }

    if (isOrganizer !== undefined) {
      targetUser.isOrganizer = Boolean(isOrganizer);
    }

    // Any role or status change invalidates the user's existing sessions.
    if (targetUser.role !== before.role || (targetUser.status || "active") !== before.status) {
      targetUser.sessionVersion = (targetUser.sessionVersion || 0) + 1;
    }

    await targetUser.save();

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const audits: Array<[typeof ADMIN_AUDIT_ACTIONS[keyof typeof ADMIN_AUDIT_ACTIONS], Record<string, string | boolean>]> = [];
    if (targetUser.role !== before.role) {
      audits.push([ADMIN_AUDIT_ACTIONS.USER_ROLE_CHANGED, { from: before.role, to: targetUser.role }]);
    }
    if ((targetUser.status || "active") !== before.status) {
      audits.push([ADMIN_AUDIT_ACTIONS.USER_STATUS_CHANGED, { from: before.status, to: targetUser.status || "active" }]);
    }
    if (Boolean(targetUser.isOrganizer) !== before.isOrganizer) {
      audits.push([ADMIN_AUDIT_ACTIONS.USER_ORGANIZER_FLAG_CHANGED, { from: before.isOrganizer, to: Boolean(targetUser.isOrganizer) }]);
    }
    for (const [action, details] of audits) {
      await recordAdminAudit({
        action,
        actor: currentUser,
        targetType: "user",
        targetId: String(targetUser._id),
        targetEmail: targetUser.email,
        details,
        ipAddress: ip,
      });
    }

    return NextResponse.json({
      success: true,
      message: `User ${targetUser.name} updated successfully.`,
      user: {
        id: targetUser._id.toString(),
        name: targetUser.name,
        email: targetUser.email,
        role: targetUser.role,
        status: targetUser.status,
        isOrganizer: targetUser.isOrganizer,
      },
    });
  } catch (error) {
    console.error("❌ Admin user update error:", error);
    return NextResponse.json(
      { success: false, message: "Failed to update user." },
      { status: 500 }
    );
  }
}
