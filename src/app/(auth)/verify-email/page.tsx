"use client";

import React, { useState, useEffect, useRef, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Mail,
  ArrowLeft,
  Loader2,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Pencil,
} from "lucide-react";
import { toast } from "@/lib/toast";

function VerifyEmailForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const emailParam = searchParams.get("email") || "";
  const sentParam = searchParams.get("sent");
  const deliveryErrorParam = searchParams.get("deliveryError") || "";

  const initialEmailFailed = sentParam === "0" || Boolean(deliveryErrorParam);

  const [email, setEmail] = useState(emailParam);
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(
    initialEmailFailed
      ? "We couldn't send your verification code right now. Please click 'Retry Sending Code' below."
      : null
  );
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(initialEmailFailed ? 0 : 60);

  // Email correction state
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [isEditingEmail, setIsEditingEmail] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState(emailParam);
  const [isUpdatingEmail, setIsUpdatingEmail] = useState(false);

  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const storedToken = sessionStorage.getItem("notari_pending_verification_token");
      if (storedToken) {
        setPendingToken(storedToken);
      }
    }
  }, []);

  // Cooldown countdown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const interval = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [cooldown]);

  // Focus the first input on mount
  useEffect(() => {
    if (!isEditingEmail) {
      inputRefs.current[0]?.focus();
    }
  }, [isEditingEmail]);

  const handleDigitChange = (index: number, val: string) => {
    const char = val.replace(/\D/g, "").slice(-1);
    const newDigits = [...digits];
    newDigits[index] = char;
    setDigits(newDigits);
    setErrorMessage(null);

    if (char && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }

    if (char && index === 5 && newDigits.every((d) => d !== "")) {
      submitCode(newDigits.join(""));
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;

    const newDigits = [...digits];
    for (let i = 0; i < pasted.length; i++) {
      newDigits[i] = pasted[i];
    }
    setDigits(newDigits);
    setErrorMessage(null);

    if (pasted.length === 6) {
      inputRefs.current[5]?.focus();
      submitCode(pasted);
    } else {
      inputRefs.current[Math.min(pasted.length, 5)]?.focus();
    }
  };

  const submitCode = async (codeToSubmit: string) => {
    if (!email) {
      setErrorMessage("Missing email address. Please return to registration.");
      toast.error("Missing email address for verification.");
      return;
    }

    if (codeToSubmit.length !== 6) {
      setErrorMessage("Please enter all 6 digits of your verification code.");
      return;
    }

    setIsVerifying(true);
    setErrorMessage(null);

    try {
      const res = await fetch("/api/auth/verify-registration-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code: codeToSubmit }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        const msg = data.message || "Invalid verification code. Please try again.";
        setErrorMessage(msg);
        toast.error("Verification failed", { description: msg });
        setIsVerifying(false);
        return;
      }

      if (typeof window !== "undefined") {
        sessionStorage.removeItem("notari_pending_verification_token");
      }

      setSuccessMessage("Email verified! Logging you into your NOTARI portal...");
      toast.success("Email verified!", {
        description: "Welcome to NOTARI! Logging you in...",
      });

      if (data.autoLoginToken) {
        const authRes = await signIn("credentials", {
          email: data.email || email,
          autoLoginToken: data.autoLoginToken,
          redirect: false,
        });

        if (authRes && !authRes.error) {
          const role = data.role || "student";
          if (role === "admin") {
            router.push("/admin");
          } else if (role === "organizer") {
            router.push("/organizer");
          } else {
            router.push("/student");
          }
          router.refresh();
          return;
        }
      }

      setIsVerifying(false);
      router.push("/login?verified=true");
    } catch {
      const msg = "Network error occurred while verifying code. Please check your connection.";
      setErrorMessage(msg);
      toast.error("Network Error", { description: msg });
      setIsVerifying(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || isResending || !email) return;

    setIsResending(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await fetch("/api/auth/resend-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, purpose: "registration" }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        const msg =
          data.message ||
          "We could not deliver the verification email right now. Please try again.";
        setErrorMessage(msg);
        toast.error("Email delivery failed", { description: msg });
        setCooldown(typeof data.cooldownRemaining === "number" ? data.cooldownRemaining : 0);
      } else {
        toast.success("Verification code sent!", {
          description: `A fresh 6-digit code was sent to ${email}.`,
        });
        setCooldown(data.cooldownRemaining || 60);
        setDigits(["", "", "", "", "", ""]);
        inputRefs.current[0]?.focus();
      }
    } catch {
      const msg = "Failed to connect to the verification server. Please check your connection.";
      setErrorMessage(msg);
      toast.error("Network Error", { description: msg });
    } finally {
      setIsResending(false);
    }
  };

  const handleUpdateEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingToken || !newEmailInput.trim()) return;

    setIsUpdatingEmail(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await fetch("/api/auth/update-pending-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pendingVerificationToken: pendingToken,
          newEmail: newEmailInput.trim().toLowerCase(),
        }),
      });

      const data = await res.json();

      if (!res.ok && res.status !== 502) {
        const msg = data.message || "Could not update email address.";
        setErrorMessage(msg);
        toast.error("Email update failed", { description: msg });
        setIsUpdatingEmail(false);
        return;
      }

      if (data.pendingVerificationToken && typeof window !== "undefined") {
        sessionStorage.setItem(
          "notari_pending_verification_token",
          data.pendingVerificationToken
        );
        setPendingToken(data.pendingVerificationToken);
      }

      const updatedEmail = data.email || newEmailInput.trim().toLowerCase();
      setEmail(updatedEmail);
      setIsEditingEmail(false);
      setDigits(["", "", "", "", "", ""]);

      if (data.emailSent) {
        toast.success("Email updated!", {
          description: `A 6-digit verification code has been sent to ${updatedEmail}.`,
        });
        setCooldown(data.cooldownRemaining || 60);
      } else {
        setErrorMessage(
          data.message ||
            "Email updated, but we could not send the verification code right now. Please retry."
        );
        toast.error("Delivery failed", {
          description: "Email updated, but delivery failed. Click Retry Sending Code.",
        });
        setCooldown(0);
      }
    } catch {
      toast.error("Network Error", {
        description: "Could not reach the server to update your email address.",
      });
    } finally {
      setIsUpdatingEmail(false);
    }
  };

  return (
    <Card className="p-6 sm:p-8 border-slate-200/80 shadow-xl bg-white rounded-2xl max-w-md w-full mx-auto">
      <div className="space-y-2 text-center mb-6">
        <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center mx-auto text-notari-primary mb-3">
          <Mail className="w-6 h-6" />
        </div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-notari-dark">
          Verify Your Email
        </h1>
        <p className="text-xs sm:text-sm text-slate-500">
          Enter the 6-digit verification code sent to{" "}
          <strong className="text-notari-dark font-semibold break-all">
            {email || "your email address"}
          </strong>
        </p>

        {pendingToken && !isEditingEmail && (
          <button
            type="button"
            onClick={() => {
              setNewEmailInput(email);
              setIsEditingEmail(true);
              setErrorMessage(null);
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-notari-primary hover:underline cursor-pointer mt-1"
          >
            <Pencil className="w-3 h-3" />
            <span>Wrong email? Correct address</span>
          </button>
        )}
      </div>

      {/* Inline Email Correction Form */}
      {isEditingEmail && (
        <form onSubmit={handleUpdateEmail} className="mb-5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <label className="text-xs font-semibold text-slate-700 block">
            Correct your email address
          </label>
          <Input
            type="email"
            value={newEmailInput}
            onChange={(e) => setNewEmailInput(e.target.value)}
            placeholder="student@oauife.edu.ng"
            required
            disabled={isUpdatingEmail}
            icon={<Mail className="w-4 h-4" />}
          />
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              disabled={isUpdatingEmail}
              className="flex-1 h-9 rounded-lg text-xs font-semibold"
            >
              {isUpdatingEmail ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  <span>Updating & Sending...</span>
                </>
              ) : (
                <span>Save & Send Code</span>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isUpdatingEmail}
              onClick={() => setIsEditingEmail(false)}
              className="h-9 rounded-lg text-xs"
            >
              Cancel
            </Button>
          </div>
        </form>
      )}

      {/* Alert Messages */}
      {successMessage && (
        <div className="mb-5 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="mb-5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-2 animate-in fade-in">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
          {cooldown === 0 && (
            <button
              type="button"
              disabled={isResending}
              onClick={handleResend}
              className="inline-flex items-center gap-1.5 text-[11px] font-bold text-rose-900 underline hover:no-underline cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isResending ? "animate-spin" : ""}`} />
              <span>{isResending ? "Retrying delivery..." : "Retry Sending Code"}</span>
            </button>
          )}
        </div>
      )}

      {/* 6-Digit OTP Input Grid */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitCode(digits.join(""));
        }}
        className="space-y-6"
      >
        <div className="flex justify-center gap-2 sm:gap-3">
          {digits.map((digit, idx) => (
            <input
              key={idx}
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={1}
              value={digit}
              onChange={(e) => handleDigitChange(idx, e.target.value)}
              onKeyDown={(e) => handleKeyDown(idx, e)}
              onPaste={handlePaste}
              disabled={isVerifying}
              aria-label={`Digit ${idx + 1}`}
              className="w-11 h-14 sm:w-12 sm:h-14 text-center font-mono text-xl sm:text-2xl font-bold rounded-xl border border-slate-300 focus:border-notari-primary focus:ring-2 focus:ring-notari-primary/20 bg-slate-50 focus:bg-white outline-none transition-all disabled:opacity-50"
            />
          ))}
        </div>

        <Button
          type="submit"
          disabled={isVerifying || digits.some((d) => d === "")}
          className="w-full h-11 rounded-xl text-xs sm:text-sm font-semibold shadow-md gap-2"
        >
          {isVerifying ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Verifying Code...</span>
            </>
          ) : (
            <span>Verify & Activate Account</span>
          )}
        </Button>
      </form>

      {/* Resend Cooldown & Navigation */}
      <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col items-center gap-3 text-xs text-slate-500">
        <div className="flex items-center gap-1.5">
          <span>Didn&apos;t receive the email?</span>
          {cooldown > 0 ? (
            <span className="font-semibold text-slate-700">
              Resend in {cooldown}s
            </span>
          ) : (
            <button
              type="button"
              disabled={isResending}
              onClick={handleResend}
              className="font-bold text-notari-primary hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {isResending ? (
                <>
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span>Sending...</span>
                </>
              ) : (
                <span>Resend Code</span>
              )}
            </button>
          )}
        </div>

        <div className="flex items-center gap-4 mt-1">
          <Link
            href="/register"
            className="inline-flex items-center gap-1 text-slate-500 hover:text-notari-dark transition-colors font-medium"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Registration</span>
          </Link>
          <span className="text-slate-300">|</span>
          <Link
            href="/login"
            className="text-slate-500 hover:text-notari-dark transition-colors font-medium"
          >
            Back to Login
          </Link>
        </div>
      </div>
    </Card>
  );
}

export default function VerifyEmailPage() {
  return (
    <div className="min-h-screen bg-notari-bg flex flex-col justify-center items-center p-4">
      <Suspense
        fallback={
          <div className="flex items-center justify-center p-12">
            <Loader2 className="w-8 h-8 animate-spin text-notari-primary" />
          </div>
        }
      >
        <VerifyEmailForm />
      </Suspense>
    </div>
  );
}
