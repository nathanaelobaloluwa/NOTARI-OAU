import { NextRequest, NextResponse } from "next/server";
import { getAdminManagementOverview } from "@/lib/admin/admin-management";
import { superadminActor, adminRouteError } from "@/lib/admin/route-helpers";

export const dynamic = "force-dynamic";

/** Superadmin only: Admin accounts, invitations and recent administrative activity. */
export async function GET(req: NextRequest) {
  try {
    const actor = await superadminActor(req);
    const data = await getAdminManagementOverview(actor);
    return NextResponse.json({ success: true, ...data });
  } catch (error) {
    return adminRouteError(error, "Admin management overview error");
  }
}
