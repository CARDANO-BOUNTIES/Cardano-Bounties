import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import {
  maskEmail,
  sendAdminDirectMessage,
  type DirectMessageChannel,
} from "@/lib/notifications";

const VALID_CHANNELS = new Set<DirectMessageChannel>(["both", "email", "in_app"]);

// GET /api/admin/messages?userId=... -- check recipient email & notification reachability
export async function GET(req: NextRequest): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const userId = req.nextUrl.searchParams.get("userId")?.trim();
  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const { data: user, error } = await supabaseAdmin
    .from("users")
    .select("id, display_name, email, email_verified_at, email_notifications_enabled")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json({
    userId: user.id,
    displayName: user.display_name || null,
    hasEmail: Boolean(user.email),
    hasVerifiedEmail: Boolean(user.email && user.email_verified_at),
    emailNotificationsEnabled: user.email_notifications_enabled !== false,
    maskedEmail: user.email ? maskEmail(user.email) : null,
  });
}

// POST /api/admin/messages -- send a direct message to a single user (in-app and/or email)
export async function POST(req: NextRequest): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const rawChannel = typeof body.channel === "string" ? body.channel : "both";
  const channel: DirectMessageChannel = VALID_CHANNELS.has(rawChannel as DirectMessageChannel)
    ? (rawChannel as DirectMessageChannel)
    : "both";
  const relatedId = typeof body.relatedId === "string" && body.relatedId.trim() ? body.relatedId.trim() : undefined;
  const actionPath = typeof body.actionPath === "string" && body.actionPath.trim().startsWith("/")
    ? body.actionPath.trim()
    : "/dashboard";
  const ctaLabel = typeof body.ctaLabel === "string" && body.ctaLabel.trim()
    ? body.ctaLabel.trim().slice(0, 60)
    : "Open Dashboard";
  const urgent = body.urgent === true;

  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }
  if (!subject || subject.length > 140) {
    return NextResponse.json({ error: "Subject is required and must be 140 characters or fewer." }, { status: 400 });
  }
  if (!message || message.length > 4000) {
    return NextResponse.json({ error: "Message is required and must be 4000 characters or fewer." }, { status: 400 });
  }

  const { data: user, error: userErr } = await supabaseAdmin
    .from("users")
    .select("id, email, email_verified_at, email_notifications_enabled")
    .eq("id", userId)
    .maybeSingle();

  if (userErr) {
    return NextResponse.json({ error: userErr.message }, { status: 500 });
  }
  if (!user) {
    return NextResponse.json({ error: "Recipient user not found." }, { status: 404 });
  }

  if (channel === "email" && (!user.email || !user.email_verified_at)) {
    return NextResponse.json(
      { error: "This user does not have a verified email address. Switch to Both or In-App Only." },
      { status: 400 },
    );
  }

  const result = await sendAdminDirectMessage({
    userId,
    subject,
    message,
    channel,
    relatedId,
    actionPath,
    ctaLabel,
    urgent,
  });

  if (channel === "email" && !result.emailSent) {
    return NextResponse.json(
      { error: result.emailError || result.emailSkippedReason || "Failed to send email." },
      { status: 502 },
    );
  }

  if (!result.inAppSent && !result.emailSent) {
    return NextResponse.json(
      { error: result.emailError || result.emailSkippedReason || "Failed to deliver message." },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    ...result,
  });
}

