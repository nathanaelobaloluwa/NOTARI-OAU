import { renderBaseEmailLayout, renderPlainText } from "./base-layout";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface AdminInvitationEmailParams {
  name: string;
  acceptUrl: string;
  expiresHours: number;
}

/**
 * Invitation to set up a NOTARI Administrator account. The link carries a
 * single-use token; the email is the only place the raw token ever exists.
 */
export function renderAdminInvitationEmail({
  name,
  acceptUrl,
  expiresHours,
}: AdminInvitationEmailParams): { html: string; text: string; subject: string } {
  const subject = "You've been invited to administer NOTARI";
  const safeName = escapeHtml(name);

  const contentHtml = `
    <p style="margin: 0 0 16px 0; font-size: 15px; color: #1E293B;">Hello <strong>${safeName}</strong>,</p>
    <p style="margin: 0 0 16px 0; font-size: 14px; color: #475569; line-height: 1.6;">
      The NOTARI platform owner has invited you to become an <strong>Administrator</strong> of NOTARI,
      Obafemi Awolowo University's events and ticketing platform.
    </p>
    <p style="margin: 0 0 16px 0; font-size: 14px; color: #475569; line-height: 1.6;">
      Use the button below to create your own password and activate your account. Nobody else,
      including the person who invited you, will know your password.
    </p>
    <div style="background-color: #FFFBEB; border-left: 4px solid #F59E0B; padding: 12px 16px; border-radius: 4px; margin: 20px 0;">
      <p style="margin: 0; font-size: 12px; color: #92400E; line-height: 1.5;">
        This link works once and expires in ${expiresHours} hours. If you weren't expecting this
        invitation, ignore this email and no account will be created.
      </p>
    </div>
  `;

  const html = renderBaseEmailLayout({
    title: "Set Up Your Administrator Account",
    previewText: "Create your password to activate your NOTARI Administrator account.",
    badge: { text: "Administrator Invitation", variant: "primary" },
    contentHtml,
    cta: { label: "Create My Password", url: acceptUrl },
    footerNote: "Administrator invitation from NOTARI 2.0 (OAU). Sign in afterwards at /login/admin.",
  });

  const text = renderPlainText({
    title: "NOTARI Administrator Invitation",
    leadText: `Hello ${name}, you've been invited to become an Administrator of NOTARI.`,
    extraText: `Open the link below to create your own password. It works once and expires in ${expiresHours} hours. If you weren't expecting this, ignore this email.`,
    ctaLabel: "Create your password",
    ctaUrl: acceptUrl,
    footerNote: "Administrator invitation from NOTARI 2.0.",
  });

  return { html, text, subject };
}

/**
 * Sent instead of an invitation when the invited address already has a NOTARI
 * account. Existing accounts are never converted into Admin accounts.
 */
export function renderAdminInvitationExistingAccountEmail({ name }: { name: string }): {
  html: string;
  text: string;
  subject: string;
} {
  const subject = "About your NOTARI Administrator invitation";
  const safeName = escapeHtml(name);

  const contentHtml = `
    <p style="margin: 0 0 16px 0; font-size: 15px; color: #1E293B;">Hello <strong>${safeName}</strong>,</p>
    <p style="margin: 0 0 16px 0; font-size: 14px; color: #475569; line-height: 1.6;">
      The NOTARI platform owner tried to invite this email address to become an Administrator,
      but this address is already linked to a NOTARI account. For security, existing accounts are
      never converted into Administrator accounts.
    </p>
    <p style="margin: 0 0 16px 0; font-size: 14px; color: #475569; line-height: 1.6;">
      If you expected this, ask the platform owner to invite a different email address (for example
      a staff address). Your existing account has not been changed.
    </p>
  `;

  const html = renderBaseEmailLayout({
    title: "Administrator Invitation Not Applied",
    previewText: "This address already has a NOTARI account, so no Administrator account was created.",
    badge: { text: "Account Notice", variant: "neutral" },
    contentHtml,
    footerNote: "Security notice from NOTARI 2.0 (OAU). If you weren't expecting this, you can ignore it.",
  });

  const text = renderPlainText({
    title: "NOTARI Administrator Invitation",
    leadText: `Hello ${name}, an Administrator invitation was issued to this address, but it already has a NOTARI account.`,
    extraText:
      "Existing accounts are never converted into Administrator accounts, and yours has not been changed. If you expected this, ask the platform owner to invite a different email address.",
    footerNote: "Security notice from NOTARI 2.0.",
  });

  return { html, text, subject };
}
