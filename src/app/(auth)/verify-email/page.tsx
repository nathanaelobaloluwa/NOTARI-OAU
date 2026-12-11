import React from "react";
import Link from "next/link";
import { Metadata } from "next";
import { CheckCircle2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EMAIL_VERIFICATION_RETIRED_MESSAGE } from "@/lib/auth/registration-policy";

export const metadata: Metadata = {
  title: "Sign in to NOTARI | NOTARI 2.0",
  robots: { index: false, follow: false },
};

/**
 * Former email-verification screen. Registration no longer requires a
 * verification code (see src/lib/auth/registration-policy.ts); this page stays
 * so old links and bookmarks land on a clear message instead of a 404.
 */
export default function VerifyEmailRetiredPage() {
  return (
    <Card className="p-5 sm:p-8 border-slate-200/80 shadow-lg bg-white rounded-2xl">
      <div className="flex flex-col items-center text-center gap-4 py-4">
        <div className="w-14 h-14 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center">
          <CheckCircle2 className="w-7 h-7 text-emerald-600" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-notari-dark">No verification code needed</h1>
          <p className="text-sm text-slate-600 max-w-sm">{EMAIL_VERIFICATION_RETIRED_MESSAGE}</p>
        </div>
        <Link href="/login" className="w-full">
          <Button className="w-full min-h-[44px] rounded-xl font-semibold">Continue to sign in</Button>
        </Link>
      </div>
    </Card>
  );
}
