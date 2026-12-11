import React from "react";
import { AdminPortalShell } from "@/components/admin/admin-portal-shell";
import { guardSuperadminPage } from "@/lib/auth/page-guards";

/**
 * NOTARI Superadmin Console Layout
 * Reuses the Admin Portal shell (Midnight Navy branding); the shell renders the
 * Superadmin navigation when the session role is `superadmin`.
 */
export default async function SuperadminLayout({ children }: { children: React.ReactNode }) {
  await guardSuperadminPage();
  return <AdminPortalShell>{children}</AdminPortalShell>;
}
