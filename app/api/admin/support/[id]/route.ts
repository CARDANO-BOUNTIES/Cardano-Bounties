import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import {
  sendAdminDirectMessage,
  type DirectMessageChannel,
} from "@/lib/notifications";

const VALID_STATUSES = new Set(["open", "replied", "resolved"]);
const VALID_CHANNELS = new Set<DirectMessageChannel>(["both", "email", "in_app"]);

// PATCH /api/admin/support/[id] -- reply to or update status of a support message
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  const adminId = req.headers.get("x-user-id");
  if (role !== "admin" || !adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const reply = typeof body.reply === "string" ? body.reply.trim() : "";
  const rawStatus = typeof body.status === "string" ? body.status.trim() : "";
  const rawChannel = typeof body.channel === "string" ? body.channel : "both";
  const channel: DirectMessageChannel = VALID_CHANNELS.has(rawChannel as DirectMessageChannel)
    ? (rawChannel as DirectMessageChannel)
    : "both";
  const urgent = body.urgent === true;

  if (reply.length > 4000) {
    return NextResponse.json(
      { error: "Reply must be 4000 characters or fewer." },
      { status: 400 },
    );
  }

  const { data: existing, error: fetchError } = await supabaseAdmin
    .from("support_messages")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (fetchError) {
    return NextResponse.json({ error: fetchError.message }, { status: 500 });
  }
  if (!existing) {
    return NextResponse.json({ error: "Support message not found" }, { status: 404 });
  }

  const nextStatus = VALID_STATUSES.has(rawStatus)
    ? rawStatus
    : reply
      ? "replied"
      : existing.status;

  const updateFields: Record<string, unknown> = {
    status: nextStatus,
    updated_at: new Date().toISOString(),
  };

  if (reply) {
    updateFields.admin_reply = reply;
    updateFields.replied_by = adminId;
    updateFields.replied_at = new Date().toISOString();
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("support_messages")
    .update(updateFields)
    .eq("id", id)
    .select("*")
    .single();

  if (updateError || !updated) {
    return NextResponse.json(
      { error: updateError?.message || "Failed to update support message" },
      { status: 500 },
    );
  }

  let delivery: {
    inAppSent: boolean;
    emailSent: boolean;
    emailError?: string;
    emailSkippedReason?: string;
  } | null = null;

  if (reply) {
    delivery = await sendAdminDirectMessage({
      userId: existing.sender_id,
      subject: `Re: ${existing.subject}`,
      message: reply,
      channel,
      relatedId: existing.bounty_id || undefined,
      actionPath: "/dashboard/messages",
      ctaLabel: "View Reply",
      urgent,
    });
  }

  return NextResponse.json({
    ok: true,
    message: updated,
    delivery,
  });
}

