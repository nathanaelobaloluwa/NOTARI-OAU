"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Loader2, UserPlus, ShieldCheck, Mail, History, RefreshCw } from "lucide-react";
import { toast } from "@/lib/toast";

interface AdminRow {
  id: string;
  name: string;
  email: string;
  status: "active" | "suspended" | "revoked";
  lastLoginAt: string | null;
  createdAt: string;
  invited: boolean;
}

interface InvitationRow {
  id: string;
  name: string;
  email: string;
  status: "pending" | "expired" | "accepted" | "cancelled";
  expiresAt: string;
  sendCount: number;
  sendsRemaining: number;
  lastSentAt: string;
  createdAt: string;
}

interface ActivityRow {
  id: string;
  action: string;
  actorEmail: string | null;
  actorRole: string | null;
  targetEmail: string | null;
  details: Record<string, string | number | boolean | null> | null;
  createdAt: string;
}

const ACTION_LABELS: Record<string, string> = {
  admin_invitation_created: "Invited administrator",
  admin_invitation_resent: "Re-sent invitation",
  admin_invitation_cancelled: "Cancelled invitation",
  admin_invitation_accepted: "Accepted invitation",
  admin_suspended: "Suspended administrator",
  admin_reactivated: "Reactivated administrator",
  admin_access_revoked: "Revoked administrator access",
  user_role_changed: "Changed user role",
  user_status_changed: "Changed user status",
  user_organizer_flag_changed: "Changed organizer access",
};

const STATUS_BADGE: Record<string, "success" | "warning" | "error" | "outline" | "subtle"> = {
  active: "success",
  suspended: "warning",
  revoked: "error",
  pending: "subtle",
  expired: "outline",
  accepted: "success",
  cancelled: "outline",
};

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AdminManagementClient() {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/superadmin/admins", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Could not load administrators.");
      setAdmins(data.admins);
      setInvitations(data.invitations);
      setActivity(data.activity);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function call(url: string, method: "POST" | "PATCH", body: object, id: string | null) {
    setBusyId(id);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || "Action failed.");
      toast.success(data.message || "Done.");
      await load();
      return true;
    } catch (error) {
      toast.error((error as Error).message);
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    const ok = await call("/api/superadmin/admins/invitations", "POST", { name, email }, "create");
    setCreating(false);
    if (ok) {
      setName("");
      setEmail("");
    }
  }

  function adminAction(admin: AdminRow, action: "suspend" | "reactivate" | "revoke") {
    const prompts = {
      suspend: `Suspend ${admin.name}? They will be signed out immediately and cannot sign in until reactivated.`,
      reactivate: `Reactivate ${admin.name}? They will need to sign in again.`,
      revoke: `Permanently revoke ${admin.name}'s Administrator access? This cannot be undone; you would need to invite a different email address to restore access.`,
    };
    if (!window.confirm(prompts[action])) return;
    void call(`/api/superadmin/admins/${admin.id}`, "PATCH", { action }, admin.id);
  }

  function invitationAction(invitation: InvitationRow, action: "resend" | "cancel") {
    if (action === "cancel" && !window.confirm(`Cancel the invitation for ${invitation.email}? Its link will stop working.`)) {
      return;
    }
    void call(`/api/superadmin/admins/invitations/${invitation.id}`, "POST", { action }, invitation.id);
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading administrators…
      </div>
    );
  }

  const openInvitations = invitations.filter((i) => i.status === "pending" || i.status === "expired");
  const pastInvitations = invitations.filter((i) => i.status === "accepted" || i.status === "cancelled");

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600" /> Admin Management
          </h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Invite trusted people to administer NOTARI. Each person receives a personal, single-use link to create
            their own password. Administrators cannot access Financial or Users &amp; roles, and cannot manage other
            administrators.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} className="shrink-0">
          <RefreshCw className="w-4 h-4 mr-1.5" /> Refresh
        </Button>
      </div>

      {/* Create invitation */}
      <Card className="p-5 border-slate-200 rounded-2xl">
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-3">
          <UserPlus className="w-4 h-4 text-indigo-600" /> Create Admin Account
        </h2>
        <form onSubmit={handleInvite} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3">
          <Input
            placeholder="Full name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            minLength={2}
            maxLength={80}
            autoComplete="off"
          />
          <Input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="off"
          />
          <Button type="submit" disabled={creating}>
            {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4 mr-1.5" />}
            Send invitation
          </Button>
        </form>
        <p className="text-xs text-slate-500 mt-2">
          The link expires after 48 hours and works once. Addresses that already have a NOTARI account are never
          converted into Administrator accounts; invite a separate address (for example a staff email).
        </p>
      </Card>

      {/* Administrators */}
      <Card className="p-5 border-slate-200 rounded-2xl overflow-x-auto">
        <h2 className="text-sm font-bold text-slate-900 mb-3">Administrators ({admins.length})</h2>
        {admins.length === 0 ? (
          <p className="text-sm text-slate-500">No Administrator accounts yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-slate-100">
                <th className="py-2 font-semibold">Administrator</th>
                <th className="py-2 font-semibold">Status</th>
                <th className="py-2 font-semibold">Last sign-in</th>
                <th className="py-2 font-semibold">Created</th>
                <th className="py-2 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {admins.map((a) => (
                <tr key={a.id} className="border-b border-slate-50">
                  <td className="py-3">
                    <div className="font-semibold text-slate-900">{a.name}</div>
                    <div className="text-xs text-slate-500">{a.email}</div>
                  </td>
                  <td className="py-3">
                    <Badge variant={STATUS_BADGE[a.status]} className="capitalize text-[11px]">{a.status}</Badge>
                  </td>
                  <td className="py-3 text-xs text-slate-600">{formatDate(a.lastLoginAt)}</td>
                  <td className="py-3 text-xs text-slate-600">{formatDate(a.createdAt)}</td>
                  <td className="py-3 text-right space-x-1.5 whitespace-nowrap">
                    {a.status === "revoked" ? (
                      <span className="text-[11px] text-slate-400 italic">Access revoked</span>
                    ) : (
                      <>
                        {a.status === "active" ? (
                          <Button size="sm" variant="ghost" disabled={busyId === a.id} onClick={() => adminAction(a, "suspend")} className="h-7 px-2.5 text-[11px] text-amber-700 hover:bg-amber-50">
                            Suspend
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" disabled={busyId === a.id} onClick={() => adminAction(a, "reactivate")} className="h-7 px-2.5 text-[11px] text-emerald-700 border-emerald-300">
                            Reactivate
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" disabled={busyId === a.id} onClick={() => adminAction(a, "revoke")} className="h-7 px-2.5 text-[11px] text-red-600 hover:bg-red-50">
                          Revoke access
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {/* Invitations */}
      <Card className="p-5 border-slate-200 rounded-2xl overflow-x-auto">
        <h2 className="text-sm font-bold text-slate-900 mb-3">Invitations</h2>
        {openInvitations.length === 0 && pastInvitations.length === 0 ? (
          <p className="text-sm text-slate-500">No invitations yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-slate-100">
                <th className="py-2 font-semibold">Invitee</th>
                <th className="py-2 font-semibold">Status</th>
                <th className="py-2 font-semibold">Expires</th>
                <th className="py-2 font-semibold">Sends</th>
                <th className="py-2 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {[...openInvitations, ...pastInvitations].map((i) => (
                <tr key={i.id} className="border-b border-slate-50">
                  <td className="py-3">
                    <div className="font-semibold text-slate-900">{i.name}</div>
                    <div className="text-xs text-slate-500">{i.email}</div>
                  </td>
                  <td className="py-3">
                    <Badge variant={STATUS_BADGE[i.status]} className="capitalize text-[11px]">{i.status}</Badge>
                  </td>
                  <td className="py-3 text-xs text-slate-600">
                    {i.status === "pending" || i.status === "expired" ? formatDate(i.expiresAt) : "—"}
                  </td>
                  <td className="py-3 text-xs text-slate-600">
                    {i.sendCount} ({i.sendsRemaining} left)
                  </td>
                  <td className="py-3 text-right space-x-1.5 whitespace-nowrap">
                    {(i.status === "pending" || i.status === "expired") && (
                      <>
                        <Button size="sm" variant="outline" disabled={busyId === i.id || i.sendsRemaining === 0} onClick={() => invitationAction(i, "resend")} className="h-7 px-2.5 text-[11px]">
                          Resend
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busyId === i.id} onClick={() => invitationAction(i, "cancel")} className="h-7 px-2.5 text-[11px] text-red-600 hover:bg-red-50">
                          Cancel
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {/* Activity */}
      <Card className="p-5 border-slate-200 rounded-2xl overflow-x-auto">
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-3">
          <History className="w-4 h-4 text-indigo-600" /> Administrative activity
        </h2>
        {activity.length === 0 ? (
          <p className="text-sm text-slate-500">No administrative activity recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {activity.map((e) => (
              <li key={e.id} className="py-2.5 flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="text-slate-800">
                  <strong>{e.actorEmail || "System"}</strong>{" "}
                  <span className="text-slate-500">{ACTION_LABELS[e.action] || e.action}</span>
                  {e.targetEmail && <> · <span className="text-slate-700">{e.targetEmail}</span></>}
                  {e.details && "from" in e.details && "to" in e.details && (
                    <span className="text-xs text-slate-500"> ({String(e.details.from)} → {String(e.details.to)})</span>
                  )}
                </span>
                <span className="text-xs text-slate-500">{formatDate(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
