import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  const adminId = req.headers.get("x-user-id");

  if (role !== "admin" || !adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const allocationId =
    typeof body.allocation_id === "string" ? body.allocation_id.trim() : "";

  if (!allocationId) {
    return NextResponse.json({ error: "allocation_id is required" }, { status: 400 });
  }

  const { data: allocation, error: allocError } = await supabaseAdmin
    .from("bounty_payout_allocations")
    .select("id, status, payout_address, contributor_id")
    .eq("id", allocationId)
    .maybeSingle();

  if (allocError) {
    return NextResponse.json({ error: allocError.message }, { status: 500 });
  }

  if (!allocation) {
    return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
  }

  if (allocation.status === "paid" || allocation.status === "cancelled") {
    return NextResponse.json(
      { error: `Allocation cannot be reserved while status is ${allocation.status}` },
      { status: 409 },
    );
  }

  if (allocation.payout_address) {
    return NextResponse.json({
      ok: true,
      payout_address: allocation.payout_address,
    });
  }

  const { data: contributor, error: userError } = await supabaseAdmin
    .from("users")
    .select("payment_address")
    .eq("id", allocation.contributor_id)
    .maybeSingle();

  if (userError) {
    return NextResponse.json({ error: userError.message }, { status: 500 });
  }

  if (!contributor?.payment_address) {
    return NextResponse.json(
      {
        error:
          "Contributor has no verified payment address. Ask them to sign in with their wallet first.",
      },
      { status: 400 },
    );
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("bounty_payout_allocations")
    .update({
      payout_address: contributor.payment_address,
      payout_address_source: "user_verified",
      updated_at: new Date().toISOString(),
    })
    .eq("id", allocationId)
    .is("payout_address", null)
    .select("payout_address")
    .maybeSingle();

  if (updateError) {
    return NextResponse.json({ error: updateError.message }, { status: 500 });
  }

  if (updated?.payout_address) {
    return NextResponse.json({
      ok: true,
      payout_address: updated.payout_address,
    });
  }

  // Concurrent call already set payout_address; re-read the authoritative stored address
  const { data: reloaded } = await supabaseAdmin
    .from("bounty_payout_allocations")
    .select("payout_address")
    .eq("id", allocationId)
    .maybeSingle();

  if (!reloaded?.payout_address) {
    return NextResponse.json(
      { error: "Unable to reserve payout address for allocation" },
      { status: 500 },
    );
  }

  return NextResponse.json({
    ok: true,
    payout_address: reloaded.payout_address,
  });
}

