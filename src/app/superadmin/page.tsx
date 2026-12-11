import React from "react";
import Link from "next/link";
import { Metadata } from "next";
import { DollarSign, UserCheck, LayoutDashboard, ShieldCheck, Users, UserCog } from "lucide-react";
import { Card } from "@/components/ui/card";
import { connectToDatabase } from "@/lib/database/mongoose";
import { User } from "@/models/User";
import { guardSuperadminPage } from "@/lib/auth/page-guards";
import { USER_ROLES } from "@/constants/roles";

export const metadata: Metadata = {
  title: "Superadmin Console | NOTARI 2.0",
};

export const dynamic = "force-dynamic";

const CONSOLE_AREAS = [
  {
    name: "Admin Management",
    href: "/superadmin/admins",
    icon: UserCog,
    description: "Invite Administrators, suspend, reactivate or revoke their access, and review admin activity. Superadmin only.",
  },
  {
    name: "Financial & Payouts",
    href: "/admin/financial",
    icon: DollarSign,
    description: "Payout accounts, payout requests, refunds and reconciliation. Superadmin only.",
  },
  {
    name: "Users & Access Control",
    href: "/admin/users",
    icon: UserCheck,
    description: "Search accounts, suspend or reactivate students and organizers, and switch Student/Organizer roles. Superadmin only.",
  },
  {
    name: "Admin Portal",
    href: "/admin",
    icon: LayoutDashboard,
    description: "Events, approvals, organizers, announcements and analytics, with full Admin access.",
  },
];

export default async function SuperadminConsolePage() {
  // Defense in depth: middleware already restricts /superadmin, but re-verify the
  // role and active status against the database before rendering anything.
  await guardSuperadminPage();

  await connectToDatabase();
  const [superadminCount, adminCount, suspendedCount, totalUsers] = await Promise.all([
    User.countDocuments({ role: USER_ROLES.SUPERADMIN }),
    User.countDocuments({ role: USER_ROLES.ADMIN }),
    User.countDocuments({ status: "suspended" }),
    User.estimatedDocumentCount(),
  ]);

  const stats = [
    { label: "Superadmins", value: superadminCount, icon: ShieldCheck },
    { label: "Admins", value: adminCount, icon: LayoutDashboard },
    { label: "Suspended Accounts", value: suspendedCount, icon: Users },
    { label: "Total Accounts", value: totalUsers, icon: UserCheck },
  ];

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-700 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-200">
          <ShieldCheck className="w-3.5 h-3.5" />
          Superadmin Console
        </span>
        <h1 className="text-3xl sm:text-4xl font-extrabold text-[#101C3A] tracking-tight leading-tight">
          Platform Governance
        </h1>
        <p className="text-sm text-slate-500 max-w-2xl">
          Platform-wide management for NOTARI 2.0. Superadmin accounts can only be created or changed
          with the offline provisioning script, never from this console.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <Card key={stat.label} className="p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">{stat.label}</span>
                <Icon className="w-4 h-4 text-slate-400" />
              </div>
              <p className="mt-3 text-2xl font-extrabold text-[#101C3A]">{stat.value}</p>
            </Card>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {CONSOLE_AREAS.map((area) => {
          const Icon = area.icon;
          return (
            <Link key={area.href} href={area.href} className="group">
              <Card className="p-5 h-full group-hover:shadow-md group-hover:border-blue-200">
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-700">
                  <Icon className="w-5 h-5" />
                </div>
                <h2 className="mt-4 text-sm font-bold text-[#101C3A]">{area.name}</h2>
                <p className="mt-1.5 text-xs text-slate-500 leading-relaxed">{area.description}</p>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
