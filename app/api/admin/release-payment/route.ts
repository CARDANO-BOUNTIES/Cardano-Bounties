import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { createNotification } from "@/lib/notifications";
import { LOVELACE_PER_ADA } from "@/lib/bountyContract";
import { verifyOnChainPayment, resolvePaymentAddressForStake } from "@/lib/blockfrost";

const TX_HASH_PATTERN = /^[0-9a-f]{64}$/i;

export async function POST(req: NextRequest): Promise<NextResponse> {
  const role = req.headers.get("x-user-role");
  const adminId = req.headers.get("x-user-id");

  if (role !== "admin" || !adminId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json();

  // Explicit rejection of old API shape
  if (body.submission_id !== undefined && body.allocation_id === undefined) {
    return NextResponse.json(
      { error: "submission_id is no longer accepted. Use allocation_id instead." },
      { status: 400 },
    );
  }

  const allocationId =
    typeof body.allocation_id === "string" ? body.allocation_id.trim() : "";
  const txHash =
    typeof body.transaction_hash === "string" ? body.transaction_hash.trim().toLowerCase() : "";

  if (!allocationId) {
    return NextResponse.json({ error: "allocation_id is required" }, { status: 400 });
  }

  if (!TX_HASH_PATTERN.test(txHash)) {
    return NextResponse.json(
      { error: "transaction_hash must be a 64 character hex transaction id" },
      { status: 400 },
    );
  }

  // Load allocation details for server-side recipient and amount verification
  const { data: allocation, error: allocFetchError } = await supabaseAdmin
    .from("bounty_payout_allocations")
    .select("id, status, amount_lovelace, contributor_id, payout_address, transaction_hash")
    .eq("id", allocationId)
    .maybeSingle();

  if (allocFetchError) {
    return NextResponse.json({ error: allocFetchError.message }, { status: 500 });
  }

  if (!allocation) {
    return NextResponse.json({ error: "Allocation not found" }, { status: 404 });
  }

  // Resolve payout address strictly from the allocation or its contributor's user record
  let targetPayoutAddress = allocation.payout_address || "";
  if (!targetPayoutAddress) {
    const { data: contributor, error: contributorError } = await supabaseAdmin
      .from("users")
      .select("payment_address, stake_address")
      .eq("id", allocation.contributor_id)
      .maybeSingle();

    if (contributorError) {
      return NextResponse.json({ error: contributorError.message }, { status: 500 });
    }

    if (contributor?.payment_address) {
      targetPayoutAddress = contributor.payment_address;
    } else if (contributor?.stake_address) {
      const resolved = await resolvePaymentAddressForStake(contributor.stake_address);
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: resolved.status });
      }
      targetPayoutAddress = resolved.paymentAddress;
      await supabaseAdmin
        .from("users")
        .update({ payment_address: targetPayoutAddress })
        .eq("id", allocation.contributor_id);
    }
  }

  if (!targetPayoutAddress) {
    return NextResponse.json(
      { error: "Contributor has no verified payment or stake address for payout" },
      { status: 400 },
    );
  }

  const verifiedAmountLovelace = Number(allocation.amount_lovelace);
  const verification = await verifyOnChainPayment({
    txHash,
    recipientAddress: targetPayoutAddress,
    expectedLovelace: verifiedAmountLovelace,
    subject: "Payout transaction",
  });

  if (!verification.ok) {
    return NextResponse.json(
      { error: verification.error },
      { status: verification.status || 400 },
    );
  }

  // Call transactional RPC with checked amount and server-resolved recipient address
  const { data, error } = await supabaseAdmin.rpc("record_allocation_payment", {
    p_allocation_id:            allocationId,
    p_tx_hash:                  txHash,
    p_admin_id:                 adminId,
    p_payout_address:           targetPayoutAddress,
    p_expected_amount_lovelace: verifiedAmountLovelace,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!data.ok) {
    return NextResponse.json({ error: data.error }, { status: 400 });
  }

  if (data.already_recorded) {
    return NextResponse.json(data);
  }

  // Fetch bounty title for the notification message
  const { data: bounty } = await supabaseAdmin
    .from("bounties")
    .select("title")
    .eq("id", data.bounty_id)
    .single();

  const adaAmount = (Number(data.amount_lovelace) / LOVELACE_PER_ADA).toFixed(2);

  await createNotification({
    userId: data.contributor_id,
    type: "payment_released",
    title: "Payment Released!",
    message: `You've been paid ${adaAmount} ADA for "${bounty?.title ?? "your submission"}".`,
    relatedId: data.bounty_id,
  });

  return NextResponse.json(data);
}
