import { NextRequest, NextResponse } from "next/server";
import { requireSuperadmin, AuthorizationError, ForbiddenError } from "@/lib/auth/rbac";
import { AdminManagementError, Actor } from "./admin-management";

export function clientIp(req: NextRequest): string | undefined {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;
}

/** Authenticates the caller as an active Superadmin (DB-verified, session-version checked). */
export async function superadminActor(req: NextRequest): Promise<Actor> {
  const user = await requireSuperadmin();
  return { id: user.id, sessionVersion: user.sessionVersion ?? 0, ipAddress: clientIp(req) };
}

/** Maps known errors to JSON responses without leaking internals. */
export function adminRouteError(error: unknown, context: string) {
  if (error instanceof AuthorizationError) {
    return NextResponse.json({ success: false, message: "Authentication required." }, { status: 401 });
  }
  if (error instanceof ForbiddenError) {
    return NextResponse.json({ success: false, message: "Forbidden. Superadmin access required." }, { status: 403 });
  }
  if (error instanceof AdminManagementError) {
    return NextResponse.json({ success: false, message: error.message }, { status: error.status });
  }
  console.error(`❌ ${context}:`, (error as Error)?.message || error);
  return NextResponse.json({ success: false, message: "Something went wrong. Please try again." }, { status: 500 });
}
