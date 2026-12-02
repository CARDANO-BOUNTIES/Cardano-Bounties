import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

// GET /api/users/resolve-address?stake=stake1...
// Returns the verified payment_address stored in the users table at sign-in time.
// Does NOT fall back to Blockfrost stake-associated addresses, because stake
// association alone does not prove ownership of a payment credential.
export async function GET(req: NextRequest): Promise<NextResponse> {
  const userId = req.headers.get("x-user-id");
  const role = req.headers.get("x-user-role");

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const stakeAddress = req.nextUrl.searchParams.get("stake");

  if (!stakeAddress) {
    return NextResponse.json({ error: "stake is required" }, { status: 400 });
  }

  const { data: userRow, error } = await supabaseAdmin
    .from("users")
    .select("payment_address, payment_address_verified_at")
    .eq("stake_address", stakeAddress)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (userRow?.payment_address && userRow?.payment_address_verified_at) {
    return NextResponse.json({
      payment_address: userRow.payment_address,
      source: "db",
    });
  }

  return NextResponse.json(
    {
      error:
        "Contributor has not registered a verified payment address. Ask them to sign in with their wallet before releasing payout.",
    },
    { status: 404 },
  );
}
