import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { maskEmail } from "@/lib/notifications";

// GET /api/admin/support -- list all user/poster support messages for the admin inbox
export async function GET(req: NextRequest): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { data, error } = await supabaseAdmin
    .from("support_messages")
    .select(`
      *,
      bounties (id, title),
      sender:users!support_messages_sender_id_fkey (
        id,
        display_name,
        stake_address,
        email,
        email_verified_at,
        email_notifications_enabled
      )
    `)
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const messages = (data || []).map((row) => {
    const rawSender = Array.isArray(row.sender) ? row.sender[0] : row.sender;
    return {
      ...row,
      sender: rawSender
        ? {
            id: rawSender.id,
            display_name: rawSender.display_name,
            stake_address: rawSender.stake_address,
            has_email: Boolean(rawSender.email),
            has_verified_email: Boolean(rawSender.email && rawSender.email_verified_at),
            email_notifications_enabled: rawSender.email_notifications_enabled !== false,
            masked_email: rawSender.email ? maskEmail(rawSender.email) : null,
          }
        : null,
    };
  });

  return NextResponse.json({ messages });
}

