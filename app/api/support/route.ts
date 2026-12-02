import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { notifyAdmins } from "@/lib/notifications";
import { shortId } from "@/lib/formatters";

const VALID_CATEGORIES = new Set([
  "payout_issue",
  "bounty_question",
  "dispute",
  "general",
]);

const CATEGORY_LABELS: Record<string, string> = {
  payout_issue: "Payout Issue",
  bounty_question: "Bounty Question",
  dispute: "Dispute",
  general: "General",
};

// GET /api/support -- list the signed-in user's own support messages and email status
export async function GET(req: NextRequest): Promise<NextResponse> {
  const userId = req.headers.get("x-user-id");
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [{ data: messages, error }, { data: user }] = await Promise.all([
    supabaseAdmin
      .from("support_messages")
      .select("*, bounties (id, title)")
      .eq("sender_id", userId)
      .order("created_at", { ascending: false }),
    supabaseAdmin
      .from("users")
      .select("email, email_verified_at")
      .eq("id", userId)
      .maybeSingle(),
  ]);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    messages: messages || [],
    hasVerifiedEmail: Boolean(user?.email && user?.email_verified_at),
  });
}

// POST /api/support -- submit a new inquiry/message to platform admins
export async function POST(req: NextRequest): Promise<NextResponse> {
  const userId = req.headers.get("x-user-id");
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const rawCategory = typeof body.category === "string" ? body.category.trim() : "general";
  const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : "general";
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const bountyId =
    typeof body.bountyId === "string" && body.bountyId.trim()
      ? body.bountyId.trim()
      : null;

  if (!subject || subject.length > 140) {
    return NextResponse.json(
      { error: "Subject is required and must be 140 characters or fewer." },
      { status: 400 },
    );
  }
  if (!message || message.length > 4000) {
    return NextResponse.json(
      { error: "Message is required and must be 4000 characters or fewer." },
      { status: 400 },
    );
  }

  // Rate limit: max 5 support messages per user per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count: recentCount, error: countError } = await supabaseAdmin
    .from("support_messages")
    .select("id", { count: "exact", head: true })
    .eq("sender_id", userId)
    .gte("created_at", oneHourAgo);

  if (countError) {
    return NextResponse.json({ error: countError.message }, { status: 500 });
  }

  if ((recentCount ?? 0) >= 5) {
    return NextResponse.json(
      { error: "You have reached the hourly message limit (5/hour). Please wait before sending another message." },
      { status: 429 },
    );
  }

  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("support_messages")
    .insert({
      sender_id: userId,
      bounty_id: bountyId,
      category,
      subject,
      message,
      status: "open",
    })
    .select("*, bounties (id, title)")
    .single();

  if (insertError || !inserted) {
    return NextResponse.json(
      { error: insertError?.message || "Failed to send message." },
      { status: 500 },
    );
  }

  const { data: sender } = await supabaseAdmin
    .from("users")
    .select("display_name, stake_address")
    .eq("id", userId)
    .maybeSingle();

  const senderLabel =
    sender?.display_name || shortId(sender?.stake_address || userId);

  await notifyAdmins({
    type: "user_support_message",
    title: `[${CATEGORY_LABELS[category] || "Support"}] ${subject}`,
    message: `From ${senderLabel}:\n\n${message}`,
    relatedId: bountyId || undefined,
    actionPath: "/dashboard/messages",
  });

  return NextResponse.json({ ok: true, message: inserted }, { status: 201 });
}

