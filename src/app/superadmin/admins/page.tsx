import React from "react";
import { Metadata } from "next";
import { guardSuperadminPage } from "@/lib/auth/page-guards";
import { AdminManagementClient } from "@/components/superadmin/AdminManagementClient";

export const metadata: Metadata = {
  title: "Admin Management | NOTARI Superadmin Console",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function AdminManagementPage() {
  await guardSuperadminPage();
  return <AdminManagementClient />;
}
