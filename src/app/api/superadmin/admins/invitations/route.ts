import { NextRequest, NextResponse } from "next/server";
import { createAdminInvitation } from "@/lib/admin/admin-management";
import { superadminActor, adminRouteError } from "@/lib/admin/route-helpers";

/** Superadmin only: invite a person (full name + email) to become an Admin. */
export async function POST(req: NextRequest) {
  try {
    const actor = await superadminActor(req);
    const body = await req.json().catch(() => ({}));
    const result = await createAdminInvitation(actor, { name: body?.name, email: body?.email });
    return NextResponse.json(
      {
        success: true,
        // Identical wording whether or not the address already has an account.
        message: result.emailSent
          ? "Invitation processed. If this address can receive an Administrator invitation, a setup link has been sent."
          : "Invitation recorded, but the email could not be sent. Use Resend to try again.",
        invitationId: result.invitationId,
        expiresAt: result.expiresAt,
        emailSent: result.emailSent,
      },
      { status: 201 }
    );
  } catch (error) {
    return adminRouteError(error, "Create admin invitation error");
  }
}
