"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ArrowRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Opens the Organizer Dashboard after refreshing the session from the database.
 * An organizer approved after sign-in otherwise carries an old session flag
 * for up to a minute, and the middleware would send them back to /student.
 */
export function OrganizerPortalLink() {
  const router = useRouter();
  const { update } = useSession();
  const [opening, setOpening] = useState(false);

  async function openPortal() {
    setOpening(true);
    try {
      await update();
    } catch {
      // The server re-checks access anyway; navigate regardless.
    }
    router.push("/organizer");
  }

  return (
    <Button
      size="sm"
      onClick={openPortal}
      disabled={opening}
      className="w-full text-xs font-semibold rounded-xl bg-purple-600 hover:bg-purple-700 gap-1.5 shadow-sm"
    >
      <span>Organizer Portal</span>
      {opening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
    </Button>
  );
}
