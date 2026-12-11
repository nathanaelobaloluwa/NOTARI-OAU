import React from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

/**
 * Shown when an account with the legacy "organizer" role has no approved
 * organizer profile. Deliberately outside the middleware matcher (like
 * /session-ended): sending these accounts to /student or /organizer would loop.
 */
export default function OrganizerAccessUnavailablePage() {
  return (
    <Card className="p-8 border-slate-200 shadow-lg rounded-2xl bg-white flex flex-col items-center gap-4 text-center">
      <h1 className="text-lg font-bold text-notari-dark">Organizer Dashboard not available</h1>
      <p className="text-sm text-slate-600 max-w-sm">
        This account is set up as an organizer, but it doesn&apos;t have an approved organizer profile, so the
        Organizer Dashboard can&apos;t be opened. Please contact NOTARI administration to complete your organizer
        approval.
      </p>
      <Link href="/session-ended">
        <Button variant="outline" className="rounded-xl text-xs font-semibold">
          Sign out
        </Button>
      </Link>
    </Card>
  );
}
