import { NextRequest, NextResponse } from "next/server";
import { resendAdminInvitation, cancelAdminInvitation, AdminManagementError } from "@/lib/admin/admin-management";
import { superadminActor, adminRouteError } from "@/lib/admin/route-helpers";

/** Superadmin only: { action: "resend" | "cancel" } on a pending invitation. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await superadminActor(req);
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    if (body?.action === "resend") {
      const result = await resendAdminInvitation(actor, id);
      return NextResponse.json({
        success: true,
        message: result.emailSent ? "Invitation re-sent with a new link. The previous link no longer works." : "The new link could not be emailed. Try again shortly.",
        expiresAt: result.expiresAt,
        sendsRemaining: result.sendsRemaining,
      });
    }
    if (body?.action === "cancel") {
      await cancelAdminInvitation(actor, id);
      return NextResponse.json({ success: true, message: "Invitation cancelled. Its link no longer works." });
    }
    throw new AdminManagementError("Unknown action.");
  } catch (error) {
    return adminRouteError(error, "Admin invitation action error");
  }
}
