import { supabaseAdmin } from "@/lib/supabase";
import { NextRequest, NextResponse } from "next/server";
import * as jwt from "jsonwebtoken";
import { checkSignature, deserializeAddress } from "@meshsdk/core";
import { getCardanoNetwork } from "@/lib/blockfrost";

const JWT_SECRET = process.env.JWT_SECRET!;

function validateCardanoPaymentAddress(rawAddress: unknown): { ok: true; address: string } | { ok: false; error: string } {
  if (typeof rawAddress !== "string" || !rawAddress.trim()) {
    return { ok: false, error: "payment_address must be a non-empty string" };
  }

  const trimmed = rawAddress.trim();
  const configuredNetwork = getCardanoNetwork();
  const isMainnet = configuredNetwork === "mainnet";
  const expectedPrefix = isMainnet ? "addr1" : "addr_test1";

  if (!trimmed.startsWith(expectedPrefix)) {
    return {
      ok: false,
      error: `payment_address must be a ${isMainnet ? "mainnet (addr1...)" : "testnet/preprod (addr_test1...)"} address`,
    };
  }

  try {
    const decoded = deserializeAddress(trimmed);
    if (!decoded.pubKeyHash && !decoded.scriptHash) {
      return { ok: false, error: "payment_address must contain a payment credential" };
    }
    return { ok: true, address: trimmed };
  } catch {
    return { ok: false, error: "payment_address is not a valid Bech32 Cardano address" };
  }
}

// POST /api/auth/verify
export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = await req.json();
  const { address, signature, payment_address } = body;

  if (!address || !signature) {
    return NextResponse.json(
      { error: "address and signature are required" },
      { status: 400 },
    );
  }
  // Fetch the nonce we stored for this address
  const { data: user, error } = await supabaseAdmin
    .from("users")
    .select("id, nonce, nonce_expires_at, role, payment_address_verified_at")
    .eq("stake_address", address)
    .single();

  if (error || !user) {
    return NextResponse.json({ error: "Address not found" }, { status: 404 });
  }

  // Check nonce hasn't expired yet
  if (new Date(user.nonce_expires_at) < new Date()) {
    return NextResponse.json(
      { error: "Nonce expired, please try again" },
      { status: 401 },
    );
  }

  const isValid = checkSignature(user.nonce, signature, address)

  if (!isValid) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  // Validate optional payment_address before updating user record
  let verifiedPaymentAddress: string | null = null;
  if (payment_address !== undefined && payment_address !== null && payment_address !== "") {
    const addrCheck = validateCardanoPaymentAddress(payment_address);
    if (!addrCheck.ok) {
      return NextResponse.json({ error: addrCheck.error }, { status: 400 });
    }
    verifiedPaymentAddress = addrCheck.address;
  }

  // Clear the nonce so it can't be reused, and persist verified payment_address if provided
  const { error: updateError } = await supabaseAdmin
    .from("users")
    .update({
      nonce: null,
      nonce_expires_at: null,
      ...(verifiedPaymentAddress
        ? {
            payment_address: verifiedPaymentAddress,
            payment_address_verified_at: new Date().toISOString(),
          }
        : {}),
    })
    .eq("stake_address", address);

  if (updateError) {
    return NextResponse.json(
      { error: updateError.message || "Failed to update authentication state" },
      { status: 500 },
    );
  }

  const paymentAddressVerified = Boolean(
    verifiedPaymentAddress || user.payment_address_verified_at,
  );

  //   Issue a JWT valid for 7 days
  const token = jwt.sign(
    {
      userId: user.id,
      address,
      role: user.role || "contributor",
      paymentAddressVerified,
    },
    JWT_SECRET,
    { expiresIn: "7d" },
  );

  return NextResponse.json({ token, paymentAddressVerified });
}
