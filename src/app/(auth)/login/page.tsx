"use client";

import React, { Suspense } from "react";
import { Card } from "@/components/ui/card";
import { NotariLoader } from "@/components/shared/notari-loader";
import { PortalLoginForm } from "@/components/auth/portal-login-form";
import { LOGIN_PORTALS } from "@/constants/roles";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <Card className="p-8 border-slate-200 shadow-lg rounded-2xl bg-white h-96 flex items-center justify-center">
          <NotariLoader size="lg" text="Loading NOTARI..." />
        </Card>
      }
    >
      <PortalLoginForm portal={LOGIN_PORTALS.MEMBER} />
    </Suspense>
  );
}
