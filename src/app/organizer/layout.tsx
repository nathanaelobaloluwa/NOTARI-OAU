import React from "react";
import { OrganizerPortalShell } from "@/components/organizer/organizer-portal-shell";
import { guardOrganizerPage } from "@/lib/auth/page-guards";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { NotariLogo } from "@/components/shared/notari-logo";

/**
 * NOTARI Organizer Portal Layout
 * Wraps all organizer management routes inside the authenticated OrganizerPortalShell.
 * Renders <NotariLogo variant="organizer" /> in the navigation sidebar.
 */
export default async function OrganizerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Server-side, database-verified organizer check on every portal load
  // (middleware only sees the session cookie).
  await guardOrganizerPage();
  return <OrganizerPortalShell>{children}</OrganizerPortalShell>;
}
