import React, { Suspense } from "react";
import { Metadata } from "next";
import { Card } from "@/components/ui/card";
import { NotariLoader } from "@/components/shared/notari-loader";
import { PortalLoginForm } from "@/components/auth/portal-login-form";
import { LOGIN_PORTALS } from "@/constants/roles";

export const metadata: Metadata = {
  title: "Superadmin Console Sign In | NOTARI 2.0",
  robots: { index: false, follow: false },
};

export default function SuperadminLoginPage() {
  return (
    <Suspense
      fallback={
        <Card className="p-8 border-slate-200 shadow-lg rounded-2xl bg-white h-96 flex items-center justify-center">
          <NotariLoader size="lg" text="Loading NOTARI..." />
        </Card>
      }
    >
      <PortalLoginForm portal={LOGIN_PORTALS.SUPERADMIN} />
    </Suspense>
  );
}
