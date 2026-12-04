"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { BrowserWallet } from "@meshsdk/core";
import type { Wallet } from "@meshsdk/common";

type WalletContextValue = {
  wallet: BrowserWallet | null;
  wallets: Wallet[];
  walletId: string;
  walletName: string;
  address: string;
  stakeAddress: string;
  connected: boolean;
  connecting: boolean;
  signingIn: boolean;
  isAuthenticated: boolean;
  paymentAddressVerified: boolean;
  token: string | null;
  role: string | null;
  error: string;
  loadWallets: () => Promise<void>;
  connectWallet: (walletId: string) => Promise<void>;
  disconnectWallet: () => void;
  reauthenticate: () => Promise<void>;
};

const WalletContext = createContext<WalletContextValue | null>(null);
const STORAGE_WALLET_KEY = process.env.NEXT_PUBLIC_STORAGE_WALLET_KEY!;
const STORAGE_TOKEN_KEY = process.env.NEXT_PUBLIC_STORAGE_TOKEN_KEY!;

async function toBech32Address(address: string) {
  if (!address) return "";
  if (address.startsWith("addr") || address.startsWith("stake")) {
    return address;
  }
  try {
    const { cst } = await import("@meshsdk/core");
    return cst.deserializeAddress(address).toBech32();
  } catch (err) {
    console.error("Failed to convert address to Bech32:", err);
    return address;
  }
}

async function resolveWalletAddress(wallet: BrowserWallet) {
  const usedAddresses = await wallet.getUsedAddresses();
  const changeAddress = await wallet.getChangeAddress();
  const rawAddress = usedAddresses[0] || changeAddress || "";
  return toBech32Address(rawAddress);
}

async function resolveStakeAddress(wallet: BrowserWallet) {
  const stakeAddresses = await wallet.getRewardAddresses();
  const rawAddress = stakeAddresses[0] || "";
  return toBech32Address(rawAddress);
}

function isTokenExpired(token: string | null): boolean {
  if (!token) return true;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return true;
    const payload = JSON.parse(atob(parts[1]));
    if (!payload.exp) return true;
    return payload.exp * 1000 < Date.now();
  } catch {
    return true;
  }
}

type DecodedToken = {
  userId: string;
  address: string;
  role: string;
  paymentAddressVerified?: boolean;
  exp: number;
};

function decodeToken(token: string | null): DecodedToken | null {
  if (!token) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(atob(parts[1])) as DecodedToken;
  } catch {
    return null;
  }
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [walletId, setWalletId] = useState("");
  const [walletName, setWalletName] = useState("");
  const [address, setAddress] = useState("");
  const [stakeAddress, setStakeAddress] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [paymentAddressVerified, setPaymentAddressVerified] = useState(false);
  const [error, setError] = useState("");

  const loadWallets = useCallback(async () => {
    setError("");
    try {
      const { BrowserWallet } = await import("@meshsdk/core");
      setWallets(await BrowserWallet.getAvailableWallets());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to detect wallet extensions.");
    }
  }, []);

  const authenticateWallet = useCallback(async (activeWallet: BrowserWallet, activeStakeAddress: string, activePaymentAddress: string) => {
    setSigningIn(true);
    setError("");
    try {
      // 1. Get nonce
      const nonceUrl = `/api/auth/nonce?address=${encodeURIComponent(activeStakeAddress)}`;
      const nonceRes = await fetch(nonceUrl);
      if (!nonceRes.ok) {
        const nonceData = (await nonceRes.json().catch(() => null)) as { error?: string } | null;
        throw new Error(nonceData?.error || "Failed to fetch login challenge from server.");
      }
      const { nonce } = await nonceRes.json();

      // 2. Sign nonce using wallet (stake address, nonce payload)
      // 2. Sign nonce using wallet (nonce first, then stake address)
      const signature = await activeWallet.signData(nonce, activeStakeAddress);

      // 3. Post to verify route (send payment_address only after signature verification)
      const verifyRes = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: activeStakeAddress,
          signature,
          ...(activePaymentAddress ? { payment_address: activePaymentAddress } : {}),
        }),
      });

      const verifyData = await verifyRes.json();
      if (!verifyRes.ok) {
        throw new Error(verifyData.error || "Authentication signature verification failed.");
      }

      // 4. Save and set JWT
      const jwtToken = verifyData.token;
      window.localStorage.setItem(STORAGE_TOKEN_KEY, jwtToken);
      setToken(jwtToken);

      const decoded = decodeToken(jwtToken);
      setRole(decoded?.role || "contributor");
      setPaymentAddressVerified(
        Boolean(verifyData.paymentAddressVerified ?? decoded?.paymentAddressVerified ?? activePaymentAddress),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication signature failed.");
      window.localStorage.removeItem(STORAGE_TOKEN_KEY);
      setToken(null);
      setRole(null);
      setPaymentAddressVerified(false);
      throw err;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const connectWallet = useCallback(async (nextWalletId: string) => {
    setConnecting(true);
    setError("");
    try {
      const { BrowserWallet } = await import("@meshsdk/core");
      const connectedWallet = await BrowserWallet.enable(nextWalletId);
      const nextAddress = await resolveWalletAddress(connectedWallet);
      const nextStakeAddress = await resolveStakeAddress(connectedWallet);
      
      if (!nextStakeAddress) {
        throw new Error("Unable to retrieve your wallet's stake key. Please verify your wallet configuration.");
      }

      const availableWallets = wallets.length > 0 ? wallets : await BrowserWallet.getAvailableWallets();
      const availableWallet = availableWallets.find((item) => item.id === nextWalletId);

      setWallet(connectedWallet);
      setWallets(availableWallets);
      setWalletId(nextWalletId);
      setWalletName(availableWallet?.name || nextWalletId);
      setAddress(nextAddress);
      setStakeAddress(nextStakeAddress);
      window.localStorage.setItem(STORAGE_WALLET_KEY, nextWalletId);

      // Automatically authenticate on initial connection, passing the payment
      // address so it gets stored in the DB for future payouts
      await authenticateWallet(connectedWallet, nextStakeAddress, nextAddress);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to connect wallet.");
      throw err;
    } finally {
      setConnecting(false);
    }
  }, [wallets, authenticateWallet]);

  const disconnectWallet = useCallback(() => {
    setWallet(null);
    setWalletId("");
    setWalletName("");
    setAddress("");
    setStakeAddress("");
    setToken(null);
    setRole(null);
    setPaymentAddressVerified(false);
    setError("");
    window.localStorage.removeItem(STORAGE_WALLET_KEY);
    window.localStorage.removeItem(STORAGE_TOKEN_KEY);
  }, []);

  const reauthenticate = useCallback(async () => {
    if (!wallet) {
      throw new Error("No connected wallet found to authenticate.");
    }
    const freshStakeAddress = (await resolveStakeAddress(wallet)) || stakeAddress;
    if (!freshStakeAddress) {
      throw new Error("Unable to retrieve your wallet's stake key.");
    }
    const freshPaymentAddress = (await resolveWalletAddress(wallet)) || address;
    if (freshStakeAddress !== stakeAddress) {
      setStakeAddress(freshStakeAddress);
    }
    if (freshPaymentAddress && freshPaymentAddress !== address) {
      setAddress(freshPaymentAddress);
    }
    await authenticateWallet(wallet, freshStakeAddress, freshPaymentAddress);
  }, [wallet, stakeAddress, address, authenticateWallet]);

  useEffect(() => {
    let isMounted = true;

    async function restoreSession() {
      const storedWalletId = window.localStorage.getItem(STORAGE_WALLET_KEY);
      const storedToken = window.localStorage.getItem(STORAGE_TOKEN_KEY);

      if (!storedWalletId) return;

      try {
        setConnecting(true);
        const { BrowserWallet } = await import("@meshsdk/core");
        const availableWallets = await BrowserWallet.getAvailableWallets();
        const availableWallet = availableWallets.find((item) => item.id === storedWalletId);

        if (!availableWallet) {
          window.localStorage.removeItem(STORAGE_WALLET_KEY);
          window.localStorage.removeItem(STORAGE_TOKEN_KEY);
          return;
        }

        const restoredWallet = await BrowserWallet.enable(storedWalletId);
        const restoredAddress = await resolveWalletAddress(restoredWallet);
        const restoredStake = await resolveStakeAddress(restoredWallet);

        if (!isMounted) return;

        setWallet(restoredWallet);
        setWallets(availableWallets);
        setWalletId(storedWalletId);
        setWalletName(availableWallet.name || storedWalletId);
        setAddress(restoredAddress);
        setStakeAddress(restoredStake);

        const decoded = decodeToken(storedToken);
        const matchesWallet =
          Boolean(decoded?.address) &&
          Boolean(restoredStake) &&
          decoded?.address === restoredStake;

        if (storedToken && !isTokenExpired(storedToken) && matchesWallet) {
          setToken(storedToken);
          setRole(decoded?.role || "contributor");
          setPaymentAddressVerified(Boolean(decoded?.paymentAddressVerified));
        } else {
          // Token expired, missing, or belongs to a different wallet account
          window.localStorage.removeItem(STORAGE_TOKEN_KEY);
          setToken(null);
          setRole(null);
          setPaymentAddressVerified(false);
        }
      } catch {
        if (isMounted) {
          window.localStorage.removeItem(STORAGE_WALLET_KEY);
          window.localStorage.removeItem(STORAGE_TOKEN_KEY);
          setError("Unable to restore your previous wallet session.");
        }
      } finally {
        if (isMounted) setConnecting(false);
      }
    }

    void restoreSession();

    return () => {
      isMounted = false;
    };
  }, []);

  const isAuthenticated = useMemo(() => {
    return Boolean(token && !isTokenExpired(token));
  }, [token]);

  const value = useMemo(
    () => ({
      wallet,
      wallets,
      walletId,
      walletName,
      address,
      stakeAddress,
      connected: Boolean(wallet && address),
      connecting,
      signingIn,
      isAuthenticated,
      paymentAddressVerified,
      token,
      role,
      error,
      loadWallets,
      connectWallet,
      disconnectWallet,
      reauthenticate,
    }),
    [
      wallet,
      wallets,
      walletId,
      walletName,
      address,
      stakeAddress,
      connecting,
      signingIn,
      isAuthenticated,
      paymentAddressVerified,
      token,
      role,
      error,
      loadWallets,
      connectWallet,
      disconnectWallet,
      reauthenticate,
    ]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useAppWallet() {
  const context = useContext(WalletContext);
  if (!context) {
    throw new Error("useAppWallet must be used inside WalletProvider");
  }
  return context;
}
