export type CardanoNetwork = "mainnet" | "preprod" | "preview";

type BlockfrostAmount = {
  unit: string;
  quantity: string;
};

type BlockfrostTx = {
  hash: string;
  block_height?: number | null;
};

type BlockfrostLatestBlock = {
  height?: number | null;
};

type BlockfrostTxUtxos = {
  outputs: Array<{
    address: string;
    amount: BlockfrostAmount[];
  }>;
};

export type EscrowVerificationResult =
  | { ok: true; confirmations: number; receivedLovelace: number }
  | { ok: false; error: string; status?: number };

export function getCardanoNetwork(): CardanoNetwork {
  const raw = (
    process.env.CARDANO_NETWORK ||
    process.env.NEXT_PUBLIC_CARDANO_NETWORK ||
    process.env.NEXT_PUBLIC_BLOCKFROST_NETWORK ||
    "preprod"
  )
    .trim()
    .toLowerCase();

  if (raw === "mainnet" || raw === "preprod" || raw === "preview") {
    return raw;
  }
  return "preprod";
}

export function buildDemeterBlockfrostUrl(rawUrl: string, key?: string): string {
  const withProtocol = /^https?:\/\//i.test(rawUrl.trim())
    ? rawUrl.trim()
    : `https://${rawUrl.trim()}`;
  const parsed = new URL(withProtocol);

  const trimmedKey = key?.trim();
  if (trimmedKey && !parsed.hostname.startsWith(`${trimmedKey}.`)) {
    parsed.hostname = `${trimmedKey}.${parsed.hostname}`;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\/api\/v0$/i, "");
  parsed.pathname = `${cleanPath}/api/v0`;
  return parsed.toString().replace(/\/+$/, "");
}

export function getCardanoIndexerConfig(network: CardanoNetwork = getCardanoNetwork()): {
  baseUrl: string;
  headers: Record<string, string>;
  provider: "demeter" | "blockfrost";
  configured: boolean;
} {
  const demeterByNetwork: Record<CardanoNetwork, { url?: string; key?: string }> = {
    mainnet: {
      url: process.env.DEMETER_BLOCKFROST_URL_MAINNET,
      key: process.env.DEMETER_BLOCKFROST_KEY_MAINNET,
    },
    preprod: {
      url: process.env.DEMETER_BLOCKFROST_URL_PREPROD,
      key: process.env.DEMETER_BLOCKFROST_KEY_PREPROD,
    },
    preview: {
      url: process.env.DEMETER_BLOCKFROST_URL_PREVIEW,
      key: process.env.DEMETER_BLOCKFROST_KEY_PREVIEW,
    },
  };

  const demeter = demeterByNetwork[network];
  if (demeter.url?.trim()) {
    const key = demeter.key?.trim();
    const baseUrl = buildDemeterBlockfrostUrl(demeter.url, key);
    return {
      baseUrl,
      headers: key ? { "dmtr-api-key": key } : {},
      provider: "demeter",
      configured: Boolean(key || baseUrl.includes(".dmtr")),
    };
  }

  const projectId =
    process.env.BLOCKFROST_PREPROD_PROJECT_ID || process.env.BLOCKFROST_PROJECT_ID || "";
  return {
    baseUrl: `https://cardano-${network}.blockfrost.io/api/v0`,
    headers: projectId ? { project_id: projectId } : {},
    provider: "blockfrost",
    configured: Boolean(projectId),
  };
}

export function getMinConfirmations(network: CardanoNetwork = getCardanoNetwork()): number {
  const raw = process.env.CARDANO_MIN_CONFIRMATIONS || process.env.BLOCKFROST_MIN_CONFIRMATIONS;
  if (raw) {
    const configured = Number(raw);
    if (Number.isFinite(configured) && configured > 0) {
      return Math.floor(configured);
    }
  }
  return network === "mainnet" ? 2 : 1;
}

export function assertAddressMatchesNetwork(
  address: string,
  network: CardanoNetwork = getCardanoNetwork(),
  label = "Address",
): string | null {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed) {
    return `${label} is required`;
  }

  const isTestnetAddr = trimmed.startsWith("addr_test1") || trimmed.startsWith("stake_test1");
  const isMainnetAddr =
    (trimmed.startsWith("addr1") || trimmed.startsWith("stake1")) && !isTestnetAddr;

  if (network === "mainnet" && isTestnetAddr) {
    return `${label} is a testnet address, but CARDANO_NETWORK is set to mainnet`;
  }

  if (network !== "mainnet" && isMainnetAddr) {
    return `${label} is a mainnet address, but CARDANO_NETWORK is set to ${network}`;
  }

  return null;
}

async function indexerGet<T>(
  path: string,
  network: CardanoNetwork,
): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number }> {
  const config = getCardanoIndexerConfig(network);

  if (!config.configured) {
    return {
      ok: false,
      error: `Cardano indexer is not configured for ${network}`,
      status: 500,
    };
  }

  const response = await fetch(`${config.baseUrl}${path}`, {
    headers: config.headers,
    cache: "no-store",
  });

  if (!response.ok) {
    if (response.status === 404) {
      return {
        ok: false,
        error: "Transaction is not indexed on the Cardano network yet. Wait a few seconds and retry.",
        status: 425,
      };
    }

    return {
      ok: false,
      error: `Cardano indexer request failed with status ${response.status}`,
      status: response.status,
    };
  }

  return { ok: true, data: (await response.json()) as T };
}

export async function verifyOnChainPayment({
  txHash,
  recipientAddress,
  expectedLovelace,
  subject = "Transaction",
}: {
  txHash: string;
  recipientAddress: string;
  expectedLovelace: number;
  subject?: string;
}): Promise<EscrowVerificationResult> {
  const network = getCardanoNetwork();
  const addressError = assertAddressMatchesNetwork(recipientAddress, network, `${subject} recipient`);
  if (addressError) {
    return { ok: false, error: addressError, status: 400 };
  }

  const normalizedHash = txHash.trim().toLowerCase();
  const [txResult, latestBlockResult, utxosResult] = await Promise.all([
    indexerGet<BlockfrostTx>(`/txs/${normalizedHash}`, network),
    indexerGet<BlockfrostLatestBlock>("/blocks/latest", network),
    indexerGet<BlockfrostTxUtxos>(`/txs/${normalizedHash}/utxos`, network),
  ]);

  if (!txResult.ok) return txResult;
  if (!latestBlockResult.ok) return latestBlockResult;
  if (!utxosResult.ok) return utxosResult;

  const txBlockHeight = txResult.data.block_height;
  const latestBlockHeight = latestBlockResult.data.height;
  const confirmations =
    typeof txBlockHeight === "number" && typeof latestBlockHeight === "number"
      ? Math.max(0, latestBlockHeight - txBlockHeight + 1)
      : 0;

  const minConfirmations = getMinConfirmations(network);
  if (confirmations < minConfirmations) {
    return {
      ok: false,
      error: `${subject} has ${confirmations} confirmation(s); ${minConfirmations} required`,
      status: 425,
    };
  }

  const receivedLovelace = utxosResult.data.outputs
    .filter((output) => output.address === recipientAddress)
    .reduce((sum, output) => {
      const lovelace = output.amount.find((amount) => amount.unit === "lovelace");
      return sum + Number(lovelace?.quantity || "0");
    }, 0);

  if (receivedLovelace < expectedLovelace) {
    return {
      ok: false,
      error: `${subject} paid ${receivedLovelace} lovelace to ${recipientAddress}; expected at least ${expectedLovelace}`,
      status: 400,
    };
  }

  return { ok: true, confirmations, receivedLovelace };
}

export async function verifyEscrowPayment({
  txHash,
  escrowAddress,
  expectedLovelace,
}: {
  txHash: string;
  escrowAddress: string;
  expectedLovelace: number;
}): Promise<EscrowVerificationResult> {
  return verifyOnChainPayment({
    txHash,
    recipientAddress: escrowAddress,
    expectedLovelace,
    subject: "Escrow transaction",
  });
}
