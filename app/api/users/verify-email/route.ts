import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token")?.trim();
  const baseUrl = (
    process.env.NODE_ENV === "development"
      ? req.nextUrl.origin
      : process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || req.nextUrl.origin
  ).replace(/\/+$/, "");

  if (!token) {
    return NextResponse.redirect(`${baseUrl}/dashboard/settings?email_error=missing_token`);
  }

  const { data: user, error } = await supabaseAdmin
    .from("users")
    .select("id, email_verification_expires_at")
    .eq("email_verification_token", token)
    .maybeSingle();

  if (error || !user) {
    return NextResponse.redirect(`${baseUrl}/dashboard/settings?email_error=invalid_token`);
  }

  if (
    !user.email_verification_expires_at ||
    new Date(user.email_verification_expires_at) < new Date()
  ) {
    return NextResponse.redirect(`${baseUrl}/dashboard/settings?email_error=expired_token`);
  }

  const { error: updateError } = await supabaseAdmin
    .from("users")
    .update({
      email_verified_at: new Date().toISOString(),
      email_verification_token: null,
      email_verification_expires_at: null,
    })
    .eq("id", user.id);

  if (updateError) {
    return NextResponse.redirect(`${baseUrl}/dashboard/settings?email_error=update_failed`);
  }

  return NextResponse.redirect(`${baseUrl}/dashboard/settings?email_verified=1`);
}

