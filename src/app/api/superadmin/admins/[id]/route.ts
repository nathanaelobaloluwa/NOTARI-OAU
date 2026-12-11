import { NextRequest, NextResponse } from "next/server";
import { updateAdminAccess, AdminAccessAction } from "@/lib/admin/admin-management";
import { superadminActor, adminRouteError } from "@/lib/admin/route-helpers";

const MESSAGES: Record<AdminAccessAction, string> = {
  suspend: "Administrator suspended. Their active sessions have been signed out.",
  reactivate: "Administrator reactivated. They must sign in again.",
  revoke: "Administrator access revoked permanently. Their active sessions have been signed out.",
};

/** Superadmin only: { action: "suspend" | "reactivate" | "revoke" } on an Admin account. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await superadminActor(req);
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const action = body?.action as AdminAccessAction;
    await updateAdminAccess(actor, id, action);
    return NextResponse.json({ success: true, message: MESSAGES[action] });
  } catch (error) {
    return adminRouteError(error, "Admin access update error");
  }
}
