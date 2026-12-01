import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { sendPlatformEmail } from "@/lib/email";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PROFILE_FIELDS =
  "id, stake_address, role, display_name, bio, email, email_verified_at, email_notifications_enabled";

export async function GET(req: NextRequest) {
  const userId = req.headers.get("x-user-id");

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: user, error } = await supabaseAdmin
    .from("users")
    .select(PROFILE_FIELDS)
    .eq("id", userId)
    .single();

  if (error || !user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json(user);
}

export async function PUT(req: NextRequest) {
  const userId = req.headers.get("x-user-id");

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { display_name, bio, email, email_notifications_enabled } = body;

    const { data: currentUser, error: fetchError } = await supabaseAdmin
      .from("users")
      .select("email, email_verified_at")
      .eq("id", userId)
      .single();

    if (fetchError || !currentUser) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const updates: Record<string, unknown> = {
      display_name: typeof display_name === "string" ? display_name.trim() || null : null,
      bio: typeof bio === "string" ? bio.trim() || null : null,
    };

    if (typeof email_notifications_enabled === "boolean") {
      updates.email_notifications_enabled = email_notifications_enabled;
    }

    let verificationSent = false;

    if (email !== undefined) {
      const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

      if (!normalizedEmail) {
        updates.email = null;
        updates.email_verified_at = null;
        updates.email_verification_token = null;
        updates.email_verification_expires_at = null;
      } else {
        if (!EMAIL_PATTERN.test(normalizedEmail)) {
          return NextResponse.json(
            { error: "Enter a valid email address." },
            { status: 400 },
          );
        }

        const isNewOrUnverified =
          normalizedEmail !== (currentUser.email || "").toLowerCase() ||
          !currentUser.email_verified_at;

        if (isNewOrUnverified) {
          const token = crypto.randomBytes(32).toString("hex");
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

          updates.email = normalizedEmail;
          updates.email_verified_at = null;
          updates.email_verification_token = token;
          updates.email_verification_expires_at = expiresAt;

          const origin = (
            process.env.NODE_ENV === "development"
              ? req.nextUrl.origin
              : process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || req.nextUrl.origin
          ).replace(/\/+$/, "");
          const verifyUrl = `${origin}/api/users/verify-email?token=${token}`;
          const emailResult = await sendPlatformEmail({
            to: normalizedEmail,
            subject: "Verify your Cardano Bounties notification email",
            heading: "Verify your notification email",
            body: "Click the button below to verify your email address for Cardano Bounties updates, submission reviews, and payout confirmations. This link expires in 24 hours.",
            ctaLabel: "Verify Email Address",
            ctaHref: verifyUrl,
          });
          verificationSent = emailResult.ok;
        }
      }
    }

    const { data: user, error } = await supabaseAdmin
      .from("users")
      .update(updates)
      .eq("id", userId)
      .select(PROFILE_FIELDS)
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ...user, verification_sent: verificationSent });
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
}
