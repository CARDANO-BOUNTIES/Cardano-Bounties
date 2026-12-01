import { Resend } from "resend";

const DEFAULT_FROM = "Cardano Bounties <onboarding@cardanobounties.com>";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function getAppBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://cardanobounties.com"
  ).replace(/\/+$/, "");
}

export async function sendPlatformEmail({
  to,
  subject,
  heading,
  body,
  ctaLabel = "Open Cardano Bounties",
  ctaHref,
}: {
  to: string;
  subject: string;
  heading: string;
  body: string;
  ctaLabel?: string;
  ctaHref?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "RESEND_API_KEY is not configured" };
  }

  const baseUrl = getAppBaseUrl();
  const safeHref = ctaHref || baseUrl;
  const safeHeading = escapeHtml(heading);
  const safeBody = escapeHtml(body).replace(/\n/g, "<br/>");
  const safeCta = escapeHtml(ctaLabel);

  try {
    const resend = new Resend(apiKey);
    await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL || DEFAULT_FROM,
      to,
      subject,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1e293b;">
          <h2 style="color:#0151c2;margin:0 0 16px;">${safeHeading}</h2>
          <p style="color:#334155;line-height:1.7;margin:0 0 24px;">${safeBody}</p>
          <a href="${escapeHtml(safeHref)}"
             style="display:inline-block;background:#0151c2;color:#ffffff;padding:12px 22px;text-decoration:none;border-radius:6px;font-weight:600;">
            ${safeCta} &rarr;
          </a>
          <hr style="border:none;border-top:1px solid #e2e8f0;margin:28px 0 16px;"/>
          <p style="color:#94a3b8;font-size:12px;margin:0;">
            Cardano Bounties &middot;
            <a href="${escapeHtml(`${baseUrl}/dashboard/settings`)}" style="color:#64748b;">
              Manage notification preferences
            </a>
          </p>
        </div>
      `,
    });
    return { ok: true };
  } catch (err) {
    console.error("Failed to send platform email:", err);
    return { ok: false, error: err instanceof Error ? err.message : "Email send failed" };
  }
}

