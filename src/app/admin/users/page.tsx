import React from "react";
import { guardSuperadminPage } from "@/lib/auth/page-guards";
import { Metadata } from "next";
import { AdminUsersClient } from "@/components/admin/AdminUsersClient";

export const metadata: Metadata = {
  title: "Users & Access Control | NOTARI 2.0 Superadmin",
  description: "Manage university student, organizer, and administrator accounts and permissions.",
};

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  await guardSuperadminPage();
  return <AdminUsersClient />;
}
