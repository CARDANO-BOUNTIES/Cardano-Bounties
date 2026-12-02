import { supabaseAdmin } from "./supabase";
import { getAppBaseUrl, sendPlatformEmail } from "./email";

export type NotificationType =
  | "submission_approved"
  | "submission_rejected"
  | "submission_not_selected"
  | "submission_changes_requested"
  | "poster_review_submitted"
  | "bounty_approved"
  | "bounty_rejected"
  | "bounty_awaiting_review"
  | "new_submission"
  | "payment_released"
  | "announcement"
  | "bounty_expiring_soon"
  | "bounty_expired"
  | "bounty_auto_reviewed"
  | "admin_message"
  | "user_support_message";

function resolveActionUrl(type: NotificationType, relatedId?: string, actionPath?: string): string {
  const baseUrl = getAppBaseUrl();
  if (actionPath) {
    return actionPath.startsWith("http") ? actionPath : `${baseUrl}${actionPath}`;
  }
  if (relatedId && type !== "announcement") {
    return `${baseUrl}/bounties/${relatedId}`;
  }
  return `${baseUrl}/dashboard`;
}

export async function createNotification({
  userId,
  type,
  title,
  message,
  relatedId,
  actionPath,
}: {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedId?: string;
  actionPath?: string;
}) {
  const { error } = await supabaseAdmin.from("notifications").insert({
    user_id: userId,
    type,
    title,
    message,
    related_id: relatedId || null,
  });

  if (error) {
    console.error("Failed to create notification:", error);
  }

  // Dual-channel email delivery when user has a verified email and notifications enabled
  try {
    const { data: user } = await supabaseAdmin
      .from("users")
      .select("email, email_verified_at, email_notifications_enabled")
      .eq("id", userId)
      .maybeSingle();

    if (user?.email && user?.email_verified_at && user?.email_notifications_enabled !== false) {
      await sendPlatformEmail({
        to: user.email,
        subject: title,
        heading: title,
        body: message,
        ctaLabel: relatedId ? "View Details" : "Open Dashboard",
        ctaHref: resolveActionUrl(type, relatedId, actionPath),
      });
    }
  } catch (err) {
    console.error("Email notification delivery error:", err);
  }
}

export async function notifyAdmins({
  type,
  title,
  message,
  relatedId,
  actionPath = "/dashboard",
}: {
  type: NotificationType;
  title: string;
  message: string;
  relatedId?: string;
  actionPath?: string;
}) {
  const { data: admins, error } = await supabaseAdmin
    .from("users")
    .select("id, email, email_verified_at")
    .eq("role", "admin");

  if (error) {
    console.error("Failed to load admin users for notification:", error);
  }

  const notifiedEmails = new Set<string>();

  if (admins && admins.length > 0) {
    await Promise.allSettled(
      admins.map(async (admin) => {
        if (admin.email && admin.email_verified_at) {
          notifiedEmails.add(admin.email.toLowerCase());
        }
        await createNotification({
          userId: admin.id,
          type,
          title,
          message,
          relatedId,
          actionPath,
        });
      }),
    );
  }

  const alertEmail = process.env.ADMIN_ALERT_EMAIL?.trim();
  if (alertEmail && !notifiedEmails.has(alertEmail.toLowerCase())) {
    await sendPlatformEmail({
      to: alertEmail,
      subject: `[Admin] ${title}`,
      heading: title,
      body: message,
      ctaLabel: "Open Admin Dashboard",
      ctaHref: resolveActionUrl(type, relatedId, actionPath),
    });
  }
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"*".repeat(Math.max(local.length - visible.length, 2))}@${domain}`;
}

export type DirectMessageChannel = "both" | "email" | "in_app";

export async function sendAdminDirectMessage({
  userId,
  subject,
  message,
  channel = "both",
  relatedId,
  actionPath = "/dashboard",
  ctaLabel = "Open Dashboard",
  urgent = false,
}: {
  userId: string;
  subject: string;
  message: string;
  channel?: DirectMessageChannel;
  relatedId?: string;
  actionPath?: string;
  ctaLabel?: string;
  urgent?: boolean;
}): Promise<{
  inAppSent: boolean;
  emailSent: boolean;
  emailError?: string;
  emailSkippedReason?: string;
}> {
  let inAppSent = false;
  let emailSent = false;
  let emailError: string | undefined;
  let emailSkippedReason: string | undefined;

  if (channel === "both" || channel === "in_app") {
    const { error } = await supabaseAdmin.from("notifications").insert({
      user_id: userId,
      type: "admin_message",
      title: subject,
      message,
      related_id: relatedId || null,
    });
    if (error) {
      console.error("Failed to create admin direct message notification:", error);
    } else {
      inAppSent = true;
    }
  }

  if (channel === "both" || channel === "email") {
    const { data: user, error: userErr } = await supabaseAdmin
      .from("users")
      .select("email, email_verified_at, email_notifications_enabled")
      .eq("id", userId)
      .maybeSingle();

    if (userErr) {
      emailError = userErr.message;
    } else if (!user?.email) {
      emailSkippedReason = "User has no email address on file.";
    } else if (!user.email_verified_at) {
      emailSkippedReason = "User has not verified their email address.";
    } else if (user.email_notifications_enabled === false && !urgent) {
      emailSkippedReason = "User has email notifications disabled.";
    } else {
      const res = await sendPlatformEmail({
        to: user.email,
        subject,
        heading: subject,
        body: message,
        ctaLabel,
        ctaHref: resolveActionUrl("admin_message", relatedId, actionPath),
      });
      emailSent = res.ok;
      if (!res.ok) {
        emailError = res.error;
      }
    }
  }

  return { inAppSent, emailSent, emailError, emailSkippedReason };
}
