import { NextRequest, NextResponse } from "next/server";
import { requireApprovedOrganizer, AuthorizationError, ForbiddenError } from "@/lib/auth/rbac";
import { announcementService } from "@/services/announcement.service";
import { organizerBroadcastSchema } from "@/validators/announcement";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    let user;
    try {
      // Approved, active organizer (or verified admin) per MongoDB, not the session flag.
      user = await requireApprovedOrganizer();
    } catch (authError) {
      if (authError instanceof AuthorizationError || authError instanceof ForbiddenError) {
        return NextResponse.json(
          { success: false, message: "Unauthorized. Organizer privileges required." },
          { status: authError instanceof AuthorizationError ? 401 : 403 }
        );
      }
      throw authError;
    }

    const { id } = await params;
    const body = await req.json();

    const validation = organizerBroadcastSchema.safeParse({
      ...body,
      eventId: id,
    });

    if (!validation.success) {
      return NextResponse.json(
        {
          success: false,
          message: "Validation failed",
          errors: validation.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const result = await announcementService.createOrganizerBroadcast(
      user.id,
      validation.data
    );

    return NextResponse.json(
      {
        success: result.success,
        message: result.message,
        announcement: result.announcement,
      },
      { status: result.status }
    );
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("❌ [ORGANIZER_EVENT_BROADCAST_ERROR]:", errorMsg);
    return NextResponse.json(
      { success: false, message: "Failed to broadcast event announcement", error: errorMsg },
      { status: 500 }
    );
  }
}
