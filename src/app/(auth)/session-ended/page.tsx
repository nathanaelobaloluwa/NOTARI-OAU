"use client";

import React, { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { signOut } from "next-auth/react";
import { Card } from "@/components/ui/card";
import { NotariLoader } from "@/components/shared/notari-loader";

/**
 * Landing page for privileged sessions that failed a database re-check
 * (account suspended, role changed, or account removed). Signs the stale
 * session out and returns the user to the matching sign-in page.
 * Deliberately outside the middleware matcher so it cannot redirect-loop.
 */
function SessionEnded() {
  const params = useSearchParams();
  const portal = params.get("portal");
  const target =
    portal === "superadmin" ? "/login/superadmin" : portal === "admin" ? "/login/admin" : "/login";

  useEffect(() => {
    void signOut({ callbackUrl: target });
  }, [target]);

  return (
    <Card className="p-8 border-slate-200 shadow-lg rounded-2xl bg-white flex flex-col items-center gap-4 text-center">
      <NotariLoader size="lg" text="Signing you out..." />
      <p className="text-sm text-slate-600 max-w-sm">
        Your session no longer has access to this area. Please sign in again.
      </p>
    </Card>
  );
}

export default function SessionEndedPage() {
  return (
    <Suspense fallback={null}>
      <SessionEnded />
    </Suspense>
  );
}
