import React from "react";
import { AdminPortalShell } from "@/components/admin/admin-portal-shell";

/**
 * NOTARI Superadmin Console Layout
 * Reuses the Admin Portal shell (Midnight Navy branding); the shell renders the
 * Superadmin navigation when the session role is `superadmin`.
 */
export default function SuperadminLayout({ children }: { children: React.ReactNode }) {
  return <AdminPortalShell>{children}</AdminPortalShell>;
}
