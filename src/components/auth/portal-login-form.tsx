"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn, getSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Mail, Lock, Eye, EyeOff, User, Building, Shield, ShieldCheck, AlertCircle, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { NotariLoader } from "@/components/shared/notari-loader";
import { toast } from "@/lib/toast";
import { LoginPortal, LOGIN_PORTALS, dashboardPathForRole } from "@/constants/roles";

type MemberTab = "student" | "organizer";

const PORTAL_COPY: Record<
  LoginPortal,
  { title: string; subtitle: string; badge?: string; placeholder: string; buttonLabel: string }
> = {
  [LOGIN_PORTALS.MEMBER]: {
    title: "Login to Your Account",
    subtitle: "Enter your university credentials to access your NOTARI portal",
    placeholder: "student@oauife.edu.ng",
    buttonLabel: "Sign In",
  },
  [LOGIN_PORTALS.ADMIN]: {
    title: "Admin Portal Sign In",
    subtitle: "Restricted to NOTARI administrators. All sign-ins are recorded.",
    badge: "Admin Portal",
    placeholder: "admin@notari.oau.edu.ng",
    buttonLabel: "Sign In to Admin Portal",
  },
  [LOGIN_PORTALS.SUPERADMIN]: {
    title: "Superadmin Console Sign In",
    subtitle: "Restricted to NOTARI platform owners. All sign-ins are recorded.",
    badge: "Superadmin Console",
    placeholder: "superadmin@notari.oau.edu.ng",
    buttonLabel: "Sign In to Superadmin Console",
  },
};

/** Only follow same-origin, path-only callback URLs (blocks open redirects). */
function safeCallbackUrl(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/login")) {
    return null;
  }
  return value;
}

/**
 * Direct email + password sign-in for every NOTARI portal. No login OTP: the
 * server validates credentials, suspension, registration verification and that
 * the account's database role belongs to this portal, then creates the session.
 */
export function PortalLoginForm({ portal }: { portal: LoginPortal }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  const callbackUrl = safeCallbackUrl(searchParams.get("callbackUrl"));
  const copy = PORTAL_COPY[portal];
  const isStaffPortal = portal !== LOGIN_PORTALS.MEMBER;

  const [memberTab, setMemberTab] = useState<MemberTab>("student");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setIsLoading(true);

    const normalizedEmail = email.toLowerCase().trim();

    try {
      const res = await signIn("credentials", {
        email: normalizedEmail,
        password,
        portal,
        redirect: false,
      });

      if (!res || res.error) {
        const msg =
          res?.code === "AccountSuspended"
            ? "This account has been suspended. Please contact NOTARI administration."
            : res?.code === "WrongPortal"
              ? "These credentials can't be used on this sign-in page. Please use the NOTARI portal that matches your account."
              : "Invalid email or password. Please verify your credentials.";
        setErrorMessage(msg);
        toast.error("Sign-in failed", { description: msg });
        setIsLoading(false);
        return;
      }

      // Destination comes from the server-issued session (set from the database at
      // sign-in), never from the tab choice. The organizer portal re-checks it server-side.
      const session = await getSession();
      const user = session?.user as { role?: string; isOrganizer?: boolean } | undefined;
      const isApprovedOrganizer = Boolean(user?.isOrganizer);

      if (!isStaffPortal && memberTab === "organizer" && !isApprovedOrganizer) {
        // Signed in as a student, but not an approved organizer: explain why on the
        // Student Dashboard (it shows the application status and the apply link).
        toast.info("Signed in as a student", {
          description: "This account doesn't have approved organizer access yet.",
        });
        router.push("/student?organizer=not-approved");
        router.refresh();
        return;
      }

      toast.success("Welcome back!", { description: "Signed in to NOTARI." });
      const destination =
        !isStaffPortal && memberTab === "organizer" ? "/organizer" : dashboardPathForRole(user?.role, isApprovedOrganizer);
      router.push(callbackUrl || destination);
      router.refresh();
    } catch (err) {
      console.error("Login network error:", err);
      const networkMsg = "Network error during sign-in. Please verify your connection.";
      setErrorMessage(networkMsg);
      toast.error("Network error", { description: networkMsg });
      setIsLoading(false);
    }
  };

  return (
    <Card className="p-5 sm:p-8 border-slate-200/80 shadow-lg bg-white rounded-2xl">
      <div className="space-y-1.5 text-center sm:text-left mb-6">
        {copy.badge && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-900 bg-indigo-50 px-2.5 py-1 rounded-full border border-indigo-200 mb-2">
            {portal === LOGIN_PORTALS.SUPERADMIN ? (
              <ShieldCheck className="w-3.5 h-3.5" />
            ) : (
              <Shield className="w-3.5 h-3.5" />
            )}
            {copy.badge}
          </span>
        )}
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-notari-dark">{copy.title}</h1>
        <p className="text-xs sm:text-sm text-slate-500">{copy.subtitle}</p>
      </div>

      {registered && !isStaffPortal && (
        <div className="mb-5 p-3 rounded-xl bg-emerald-50 border border-emerald-200/80 flex items-start gap-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>Your NOTARI account has been created successfully. Sign in with your email and password.</span>
        </div>
      )}

      {errorMessage && (
        <div className="mb-5 p-3 rounded-xl bg-rose-50 border border-rose-200/80 flex items-start gap-2.5 text-xs text-rose-800 animate-in fade-in">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Student / Organizer tabs. Choosing Organizer never grants access: after sign-in,
          approved organizers go to /organizer and everyone else gets an explanation. */}
      {!isStaffPortal && (
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl mb-6">
          {(["student", "organizer"] as MemberTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              disabled={isLoading}
              onClick={() => {
                setMemberTab(tab);
                setErrorMessage(null);
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 py-2.5 min-h-[44px] text-xs font-semibold rounded-lg transition-all disabled:opacity-50",
                memberTab === tab
                  ? tab === "student"
                    ? "bg-white text-notari-primary shadow-sm"
                    : "bg-white text-purple-600 shadow-sm"
                  : "text-slate-600 hover:text-notari-dark"
              )}
            >
              {tab === "student" ? <User className="w-3.5 h-3.5" /> : <Building className="w-3.5 h-3.5" />}
              <span>{tab === "student" ? "Student" : "Organizer"}</span>
            </button>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-slate-700">Email Address</label>
          <Input
            type="email"
            placeholder={memberTab === "organizer" && !isStaffPortal ? "organizer@oauife.edu.ng" : copy.placeholder}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            icon={<Mail className="w-4 h-4" />}
            required
            autoComplete="email"
            disabled={isLoading}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between items-center">
            <label className="text-xs font-medium text-slate-700">Password</label>
            <Link href="/forgot-password" className="text-xs font-medium text-notari-primary hover:underline">
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <Input
              type={showPassword ? "text" : "password"}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              icon={<Lock className="w-4 h-4" />}
              required
              autoComplete="current-password"
              disabled={isLoading}
            />
            <button
              type="button"
              disabled={isLoading}
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 disabled:opacity-50 cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <Button
          type="submit"
          disabled={isLoading}
          className="w-full h-11 rounded-xl font-semibold shadow-md mt-2 flex items-center justify-center gap-2"
        >
          {isLoading ? <NotariLoader size="sm" variant="white" text="Signing you in..." /> : copy.buttonLabel}
        </Button>
      </form>

      <div className="text-center text-xs text-slate-500 mt-6 space-y-2">
        {isStaffPortal ? (
          <p>
            Not a staff member?{" "}
            <Link href="/login" className="font-semibold text-notari-primary hover:underline">
              Go to the student &amp; organizer sign-in
            </Link>
          </p>
        ) : (
          <>
            <p>
              Don&apos;t have an account?{" "}
              <Link href="/register" className="font-semibold text-notari-primary hover:underline">
                Create an account
              </Link>
            </p>
            <p className="text-[11px] text-slate-400">
              NOTARI staff:{" "}
              <Link href="/login/admin" className="hover:underline">
                Admin Portal
              </Link>
              {" · "}
              <Link href="/login/superadmin" className="hover:underline">
                Superadmin Console
              </Link>
            </p>
          </>
        )}
      </div>
    </Card>
  );
}
