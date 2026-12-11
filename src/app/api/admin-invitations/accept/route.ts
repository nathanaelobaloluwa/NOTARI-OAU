import { NextRequest, NextResponse } from "next/server";
import {
  getInvitationByToken,
  acceptAdminInvitation,
  INVALID_INVITATION_MESSAGE,
} from "@/lib/admin/admin-management";
import { clientIp } from "@/lib/admin/route-helpers";

export const dynamic = "force-dynamic";

/**
 * Public endpoint for invited Administrators. The token is sent in the request
 * body (POST) so it does not end up in access logs; responses never reveal why
 * a token is invalid.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const token = typeof body?.token === "string" ? body.token : "";

    if (body?.action === "check") {
      const invitation = await getInvitationByToken(token);
      if (!invitation) {
        return NextResponse.json({ success: false, message: INVALID_INVITATION_MESSAGE }, { status: 410 });
      }
      return NextResponse.json({ success: true, name: invitation.name, email: invitation.email });
    }

    const password = typeof body?.password === "string" ? body.password : "";
    const confirmPassword = typeof body?.confirmPassword === "string" ? body.confirmPassword : "";
    if (password !== confirmPassword) {
      return NextResponse.json({ success: false, message: "Passwords do not match." }, { status: 400 });
    }

    const result = await acceptAdminInvitation({ token, password, ipAddress: clientIp(req) });
    if (result.status === "weak_password") {
      return NextResponse.json(
        { success: false, message: `Password needs: ${result.problems.join("; ")}.` },
        { status: 400 }
      );
    }
    if (result.status !== "accepted") {
      return NextResponse.json({ success: false, message: INVALID_INVITATION_MESSAGE }, { status: 410 });
    }
    return NextResponse.json({
      success: true,
      message: "Your Administrator account is ready. Sign in at the Admin portal.",
    });
  } catch (error) {
    console.error("❌ Accept admin invitation error:", (error as Error)?.message || error);
    return NextResponse.json({ success: false, message: "Something went wrong. Please try again." }, { status: 500 });
  }
}
