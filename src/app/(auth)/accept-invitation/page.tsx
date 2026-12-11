"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShieldCheck, Lock, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";

type Stage = "checking" | "ready" | "invalid" | "done";

/**
 * Invited Administrators create their own password here. The single-use token
 * arrives in the URL fragment (#token=...), which is never sent to the server
 * in page requests; it is removed from the address bar immediately and only
 * posted in a request body to /api/admin-invitations/accept.
 */
export default function AcceptInvitationPage() {
  const [stage, setStage] = useState<Stage>("checking");
  const [token, setToken] = useState("");
  const [invitee, setInvitee] = useState<{ name: string; email: string } | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const raw = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token") || "";
    window.history.replaceState(null, "", window.location.pathname);
    setToken(raw);
    if (!raw) {
      setStage("invalid");
      return;
    }
    fetch("/api/admin-invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "check", token: raw }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data.success) {
          setInvitee({ name: data.name, email: data.email });
          setStage("ready");
        } else {
          setStage("invalid");
        }
      })
      .catch(() => setStage("invalid"));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin-invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password, confirmPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setPassword("");
        setConfirmPassword("");
        setStage("done");
      } else if (res.status === 410) {
        setStage("invalid");
      } else {
        setError(data.message || "Could not set your password. Please try again.");
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="p-8 border-slate-200 shadow-lg rounded-2xl bg-white w-full max-w-md mx-auto">
      <div className="flex items-center gap-2 mb-6">
        <ShieldCheck className="w-6 h-6 text-indigo-600" />
        <h1 className="text-xl font-extrabold text-slate-900">Administrator account setup</h1>
      </div>

      {stage === "checking" && (
        <div className="flex items-center gap-2 text-sm text-slate-500 py-8 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" /> Checking your invitation…
        </div>
      )}

      {stage === "invalid" && (
        <div className="space-y-4">
          <div className="flex gap-2 text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              This invitation link is invalid, has already been used, or has expired. Ask the platform owner for a new
              invitation.
            </span>
          </div>
          <Link href="/login/admin" className="text-sm font-semibold text-indigo-600 hover:underline">
            Go to Admin sign-in
          </Link>
        </div>
      )}

      {stage === "done" && (
        <div className="space-y-4">
          <div className="flex gap-2 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
            <span>Your Administrator account is ready. Sign in with your email and the password you just created.</span>
          </div>
          <Link href="/login/admin">
            <Button className="w-full">Go to Admin sign-in</Button>
          </Link>
        </div>
      )}

      {stage === "ready" && invitee && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-600">
            Welcome, <strong>{invitee.name}</strong>. Create a password for <strong>{invitee.email}</strong>. Only you
            will know it.
          </p>
          <div className="space-y-1.5">
            <label htmlFor="password" className="text-xs font-semibold text-slate-700">New password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input id="password" type="password" autoComplete="new-password" className="pl-9" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} maxLength={128} />
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="confirm" className="text-xs font-semibold text-slate-700">Confirm password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input id="confirm" type="password" autoComplete="new-password" className="pl-9" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12} maxLength={128} />
            </div>
          </div>
          <p className="text-xs text-slate-500">
            At least 12 characters with upper- and lowercase letters, a number and a symbol. Avoid common words and your
            email name.
          </p>
          {error && <p className="text-sm text-rose-700">{error}</p>}
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Create password and activate account"}
          </Button>
        </form>
      )}
    </Card>
  );
}
