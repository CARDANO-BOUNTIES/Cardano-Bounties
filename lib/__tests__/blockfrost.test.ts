import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  assertAddressMatchesNetwork,
  buildDemeterBlockfrostUrl,
  getCardanoIndexerConfig,
  getCardanoNetwork,
  getMinConfirmations,
  verifyOnChainPayment,
} from "@/lib/blockfrost";

describe("Demeter / Cardano indexer configuration", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.CARDANO_NETWORK;
    delete process.env.NEXT_PUBLIC_CARDANO_NETWORK;
    delete process.env.NEXT_PUBLIC_BLOCKFROST_NETWORK;
    delete process.env.DEMETER_BLOCKFROST_URL_PREPROD;
    delete process.env.DEMETER_BLOCKFROST_KEY_PREPROD;
    delete process.env.DEMETER_BLOCKFROST_URL_MAINNET;
    delete process.env.DEMETER_BLOCKFROST_KEY_MAINNET;
    delete process.env.BLOCKFROST_PREPROD_PROJECT_ID;
    delete process.env.BLOCKFROST_PROJECT_ID;
    delete process.env.CARDANO_MIN_CONFIRMATIONS;
    delete process.env.BLOCKFROST_MIN_CONFIRMATIONS;
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it("embeds Demeter key into host and normalizes /api/v0", () => {
    expect(
      buildDemeterBlockfrostUrl("https://blockfrost-preprod.demeter.run", "dmtr_key_123"),
    ).toBe("https://dmtr_key_123.blockfrost-preprod.demeter.run/api/v0");

    expect(
      buildDemeterBlockfrostUrl("https://dmtr_key_123.blockfrost-preprod.demeter.run/api/v0/", "dmtr_key_123"),
    ).toBe("https://dmtr_key_123.blockfrost-preprod.demeter.run/api/v0");
  });

  it("selects Demeter preprod config when DEMETER_BLOCKFROST_*_PREPROD env vars are set", () => {
    process.env.NEXT_PUBLIC_CARDANO_NETWORK = "preprod";
    process.env.DEMETER_BLOCKFROST_URL_PREPROD = "https://preprod.demeter.run";
    process.env.DEMETER_BLOCKFROST_KEY_PREPROD = "dmtr_preprod_abc";

    const cfg = getCardanoIndexerConfig();
    expect(cfg.provider).toBe("demeter");
    expect(cfg.configured).toBe(true);
    expect(cfg.baseUrl).toBe("https://dmtr_preprod_abc.preprod.demeter.run/api/v0");
    expect(cfg.headers).toEqual({ "dmtr-api-key": "dmtr_preprod_abc" });
  });

  it("selects Demeter mainnet config and 2 default confirmations on mainnet", () => {
    process.env.CARDANO_NETWORK = "mainnet";
    process.env.DEMETER_BLOCKFROST_URL_MAINNET = "https://mainnet.demeter.run";
    process.env.DEMETER_BLOCKFROST_KEY_MAINNET = "dmtr_main_xyz";

    expect(getCardanoNetwork()).toBe("mainnet");
    expect(getMinConfirmations("mainnet")).toBe(2);
    expect(getMinConfirmations("preprod")).toBe(1);

    const cfg = getCardanoIndexerConfig();
    expect(cfg.provider).toBe("demeter");
    expect(cfg.baseUrl).toBe("https://dmtr_main_xyz.mainnet.demeter.run/api/v0");
  });

  it("rejects mismatched network addresses", () => {
    expect(assertAddressMatchesNetwork("addr_test1qxyz", "mainnet", "Escrow")).toContain(
      "testnet address",
    );
    expect(assertAddressMatchesNetwork("addr1qxyz", "preprod", "Escrow")).toContain(
      "mainnet address",
    );
    expect(assertAddressMatchesNetwork("addr1qxyz", "mainnet", "Escrow")).toBeNull();
    expect(assertAddressMatchesNetwork("addr_test1qxyz", "preprod", "Escrow")).toBeNull();
  });

  it("verifies on-chain payment against Demeter endpoint", async () => {
    process.env.CARDANO_NETWORK = "preprod";
    process.env.DEMETER_BLOCKFROST_URL_PREPROD = "https://preprod.demeter.run";
    process.env.DEMETER_BLOCKFROST_KEY_PREPROD = "dmtr_preprod_abc";

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/blocks/latest")) {
        return new Response(JSON.stringify({ height: 105 }), { status: 200 });
      }
      if (url.endsWith("/utxos")) {
        return new Response(
          JSON.stringify({
            outputs: [
              {
                address: "addr_test1qescrow",
                amount: [{ unit: "lovelace", quantity: "50000000" }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ hash: "a".repeat(64), block_height: 104 }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifyOnChainPayment({
      txHash: "a".repeat(64),
      recipientAddress: "addr_test1qescrow",
      expectedLovelace: 50_000_000,
      subject: "Escrow transaction",
    });

    expect(result).toEqual({
      ok: true,
      confirmations: 2,
      receivedLovelace: 50_000_000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "https://dmtr_preprod_abc.preprod.demeter.run/api/v0",
    );
  });
});

