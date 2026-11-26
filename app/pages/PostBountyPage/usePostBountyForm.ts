"use client";

import type { ChangeEvent, FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/toast/ToastProvider";
import { useAppWallet } from "@/components/wallet/WalletProvider";
import { authFetch } from "@/lib/api";
import { getEscrowLovelace } from "@/lib/cardano/amounts";
import { initiateBountyEscrow } from "@/lib/cardano/transactions/bountyEscrow";
import { MAX_WINNERS, LOVELACE_PER_ADA, PAYOUT_TYPE } from "@/lib/bountyContract";
import type { PayoutType } from "@/types/bounty";
import type { BountyForm, FieldErrors, CreatedBounty } from "./types";
import {
  initialForm,
  ESCROW_ADDRESS,
  ALLOWED_LOGO_TYPES,
  MAX_LOGO_SIZE_BYTES,
  adaFormatter,
} from "./types";
import {
  getBountyType,
  getTodayDateValue,
  getAmountBreakdown,
  getErrorMessage,
  validateForm,
  recordEscrowWithRetry,
  uploadProjectLogo,
} from "./helpers";

const PENDING_ESCROW_STORAGE_KEY = "cb_pending_escrow";
const DRAFT_STORAGE_KEY = "cb_bounty_draft";

export type PendingEscrowRecord = {
  bountyId: string;
  txHash: string;
  title: string;
};

function readPendingEscrowsFromStorage(): PendingEscrowRecord[] {
  try {
    const raw = localStorage.getItem(PENDING_ESCROW_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is PendingEscrowRecord =>
          Boolean(item && typeof item.bountyId === "string" && typeof item.txHash === "string"),
      );
    }
    if (parsed && typeof parsed.bountyId === "string" && typeof parsed.txHash === "string") {
      return [parsed as PendingEscrowRecord];
    }
    return [];
  } catch {
    return [];
  }
}

function writePendingEscrowsToStorage(records: PendingEscrowRecord[]): boolean {
  try {
    if (records.length === 0) {
      localStorage.removeItem(PENDING_ESCROW_STORAGE_KEY);
    } else {
      localStorage.setItem(PENDING_ESCROW_STORAGE_KEY, JSON.stringify(records));
    }
    return true;
  } catch {
    return false;
  }
}

export function usePostBountyForm() {
  const router = useRouter();
  const { wallet, connected, isAuthenticated, reauthenticate } = useAppWallet();
  const toast = useToast();
  const [form, setForm] = useState<BountyForm>(initialForm);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStep, setSubmitStep] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [createdTitle, setCreatedTitle] = useState("");
  const [projectLogoFile, setProjectLogoFile] = useState<File | null>(null);
  const [projectLogoName, setProjectLogoName] = useState("");
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isDraftSaved, setIsDraftSaved] = useState(false);
  const [pendingEscrows, setPendingEscrows] = useState<PendingEscrowRecord[]>([]);
  const pendingEscrow = pendingEscrows[0] ?? null;
  // Payout structure state
  const [payoutType, setPayoutType] = useState<PayoutType>(PAYOUT_TYPE.Single);
  const [maxWinners, setMaxWinners] = useState<number | string>(2);
  const [prizeRows, setPrizeRows] = useState<{ rank: number; ada: string }[]>([
    { rank: 1, ada: "" },
    { rank: 2, ada: "" },
  ]);

  useEffect(() => {
    const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setTimeout(() => {
          if (parsed && typeof parsed === "object" && "form" in parsed) {
            setForm((current) => ({ ...current, ...parsed.form }));
            if (parsed.payoutType) setPayoutType(parsed.payoutType);
            if (parsed.maxWinners !== undefined) setMaxWinners(parsed.maxWinners);
            if (Array.isArray(parsed.prizeRows) && parsed.prizeRows.length > 0) {
              setPrizeRows(parsed.prizeRows);
            }
          } else {
            setForm((current) => ({ ...current, ...parsed }));
          }
        }, 0);
      } catch (err) {
        console.error("Failed to parse saved draft", err);
      }
    }

    const storedEscrows = readPendingEscrowsFromStorage();
    if (storedEscrows.length > 0) {
      setTimeout(() => {
        setPendingEscrows(storedEscrows);
      }, 0);
    }
  }, []);

  useEffect(() => {
    const isDefaultPayout =
      payoutType === PAYOUT_TYPE.Single &&
      maxWinners === 2 &&
      prizeRows.length === 2 &&
      prizeRows.every((r) => r.ada === "");

    if (JSON.stringify(form) === JSON.stringify(initialForm) && isDefaultPayout) return;

    const timer = setTimeout(() => {
      localStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({ form, payoutType, maxWinners, prizeRows }),
      );
      setIsDraftSaved(true);

      const statusTimer = setTimeout(() => {
        setIsDraftSaved(false);
      }, 3000);
      return () => clearTimeout(statusTimer);
    }, 1000);

    return () => clearTimeout(timer);
  }, [form, payoutType, maxWinners, prizeRows]);

  const todayDateValue = useMemo(() => getTodayDateValue(), []);
  const displayType = getBountyType(form) || "Custom bounty";
  const amountBreakdown = useMemo(() => getAmountBreakdown(form.reward_amount), [form.reward_amount]);
  const rewardPreview = amountBreakdown.isValid
    ? `${adaFormatter.format(amountBreakdown.contributorReward)} ADA`
    : "Reward TBD";
  const totalFundingPreview = amountBreakdown.isValid
    ? `${adaFormatter.format(amountBreakdown.totalFunding)} ADA`
    : "Funding TBD";
  const projectNamePreview = form.project_name.trim() || "Project name optional";

  function updateField(field: keyof BountyForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({
      ...current,
      [field]: undefined,
      ...(field === "customType" ? { type: undefined } : null),
    }));
    setSubmitError("");
  }

  function handleLogoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] || null;
    setErrors((current) => ({ ...current, project_logo_url: undefined }));
    setSubmitError("");

    if (!file) {
      setProjectLogoFile(null);
      setProjectLogoName("");
      return;
    }

    if (!ALLOWED_LOGO_TYPES.includes(file.type)) {
      setProjectLogoFile(null);
      setProjectLogoName("");
      setErrors((current) => ({ ...current, project_logo_url: "Upload a JPEG, PNG, WebP, or SVG image." }));
      return;
    }

    if (file.size > MAX_LOGO_SIZE_BYTES) {
      setProjectLogoFile(null);
      setProjectLogoName("");
      setErrors((current) => ({ ...current, project_logo_url: "Project image must be under 2MB." }));
      return;
    }

    setProjectLogoFile(file);
    setProjectLogoName(file.name);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingEscrow) {
      const message = "An escrow transaction is already submitted and awaiting verification. Retry recording it before starting a new bounty.";
      setSubmitError(message);
      toast.error("Escrow verification pending", message);
      return;
    }
    const nextErrors = validateForm(form);
    setErrors(nextErrors);

    if (payoutType !== PAYOUT_TYPE.Single) {
      const parsedWinners = Number(maxWinners);
      if (isNaN(parsedWinners) || parsedWinners < 2 || parsedWinners > MAX_WINNERS) {
        toast.error("Invalid winners count", `Number of winners must be between 2 and ${MAX_WINNERS}.`);
        return;
      }

      if (payoutType === PAYOUT_TYPE.ManualSplit) {
        const rewardLovelace = Math.round((Number(form.reward_amount) || 0) * LOVELACE_PER_ADA);
        const prizeSumLovelace = prizeRows.reduce((s, r) => s + Math.round((Number(r.ada) || 0) * LOVELACE_PER_ADA), 0);
        if (rewardLovelace !== prizeSumLovelace) {
          toast.error("Invalid prize allocation", "Prizes must sum exactly to the reward pool before submitting.");
          return;
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      toast.error("Review the bounty form", "Fix the highlighted fields before funding escrow.");
      return;
    }

    if (!ESCROW_ADDRESS) {
      const message = "Escrow address is not configured. Add NEXT_PUBLIC_ESCROW_ADDRESS before posting bounties.";
      setSubmitError(message);
      toast.error("Escrow is not configured", message);
      return;
    }

    if (!connected || !wallet) {
      const message = "Connect your Cardano wallet before posting a bounty.";
      setSubmitError(message);
      toast.error("Wallet required", message);
      return;
    }

    setShowConfirmModal(true);
  }

  async function executeSubmit() {
    if (pendingEscrow) {
      setSubmitError("An unrecorded escrow transaction already exists. Use Retry Escrow Verification instead.");
      return;
    }
    if (!wallet || !ESCROW_ADDRESS) {
      setSubmitError("Wallet not connected or escrow address is missing.");
      return;
    }
    setIsSubmitting(true);
    setSubmitStep("Preparing bounty...");
    setSubmitError("");
    setCreatedTitle("");

    let createdBountyId = "";
    let escrowTxSubmitted = false;

    try {
      if (!isAuthenticated) {
        setSubmitStep("Requesting wallet signature...");
        await reauthenticate();
      }

      const bountyType = getBountyType(form);
      let projectLogoUrl = form.project_logo_url;

      if (projectLogoFile) {
        setSubmitStep("Uploading project image...");
        projectLogoUrl = await uploadProjectLogo(projectLogoFile);
      }

      const payload = {
        title: form.title.trim(),
        description: form.description.trim(),
        bounty_instructions: form.bounty_instructions.trim(),
        type: form.type,
        custom_type: form.type === "other" ? bountyType : null,
        reward_amount: amountBreakdown.contributorReward,
        platform_fee_amount: amountBreakdown.platformFee,
        total_funding_amount: amountBreakdown.totalFunding,
        deadline: form.deadline || null,
        project_name: form.project_name.trim() || null,
        project_logo_url: projectLogoUrl || null,
        payout_type: payoutType,
        max_winners: payoutType === PAYOUT_TYPE.Single ? 1 : Number(maxWinners),
        prize_structure:
          payoutType === PAYOUT_TYPE.ManualSplit
            ? prizeRows.map((r) => ({
                rank: r.rank,
                amount_lovelace: Math.round(Number(r.ada) * LOVELACE_PER_ADA),
              }))
            : null,
      };

      setSubmitStep("Creating bounty record...");
      const response = await authFetch("/api/bounties", {
        method: "POST",
        headers: {
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });

      const data = (await response.json()) as CreatedBounty;

      if (!response.ok) {
        throw new Error(data.error || "Unable to post this bounty right now.");
      }

      if (!data.id) {
        throw new Error("Bounty was created without an id. Escrow could not continue.");
      }

      createdBountyId = data.id;
      toast.info("Bounty created", "Approve the wallet transaction to lock the reward and platform fee.");

      setSubmitStep("Waiting for wallet approval...");
      const escrowLovelace = getEscrowLovelace(form.reward_amount).toString();
      const txHash = await initiateBountyEscrow({
        wallet,
        escrowAddress: ESCROW_ADDRESS,
        lovelace: escrowLovelace,
      });
      escrowTxSubmitted = true;

      const pendingRecord: PendingEscrowRecord = {
        bountyId: data.id,
        txHash,
        title: payload.title,
      };
      setPendingEscrows((prev) => [...prev.filter((r) => r.bountyId !== data.id), pendingRecord]);
      const storedOnDisk = writePendingEscrowsToStorage([
        ...readPendingEscrowsFromStorage().filter((r) => r.bountyId !== data.id),
        pendingRecord,
      ]);
      if (!storedOnDisk) {
        toast.error(
          "Local recovery data not saved",
          "Browser storage could not save recovery details. Keep this tab open until escrow recording finishes.",
        );
      }

      setSubmitStep("Recording escrow transaction...");
      const escrowRecord = await recordEscrowWithRetry({
        bountyId: data.id,
        txHash,
        escrowAddress: ESCROW_ADDRESS,
        onRetry: (attempt) => {
          setSubmitStep(`Waiting for Blockfrost indexing... retry ${attempt}/9`);
        },
      });

      setPendingEscrows((prev) => prev.filter((r) => r.bountyId !== data.id));
      writePendingEscrowsToStorage(
        readPendingEscrowsFromStorage().filter((r) => r.bountyId !== data.id),
      );
      setCreatedTitle(escrowRecord.title || escrowRecord.bounty?.title || data.title || payload.title);
      setForm(initialForm);
      setPayoutType(PAYOUT_TYPE.Single);
      setMaxWinners(2);
      setPrizeRows([
        { rank: 1, ada: "" },
        { rank: 2, ada: "" },
      ]);
      setProjectLogoFile(null);
      setProjectLogoName("");
      localStorage.removeItem(DRAFT_STORAGE_KEY);

      if (escrowRecord.verification_pending) {
        toast.success(
          "Escrow transaction submitted",
          "Your transaction hash is saved. We will keep checking on-chain confirmation from your dashboard.",
        );
      } else {
        toast.success("Bounty funded", "The bounty has been funded and is now awaiting admin review.");
      }

      router.push("/dashboard");
    } catch (error) {
      const message = getErrorMessage(error, "Unable to post this bounty right now.");

      if (createdBountyId && !escrowTxSubmitted) {
        try {
          await authFetch(`/api/bounties/${createdBountyId}`, {
            method: "DELETE",
            headers: { Accept: "application/json" },
          });
          toast.error("Bounty was not funded", "The unfunded bounty was invalidated. Please start again.");
        } catch {
          toast.error(
            "Escrow failed",
            "The wallet transaction failed, but the app could not invalidate the bounty automatically.",
          );
        }
      } else if (escrowTxSubmitted) {
        toast.error(
          "Escrow verification needs attention",
          "Your wallet transaction was submitted, but escrow recording did not complete. Click 'Retry Escrow Verification' — do not pay again.",
        );
      } else {
        toast.error("Bounty posting failed", message);
      }

      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
      setSubmitStep("");
    }
  }

  async function retryEscrowVerification(targetRecord?: PendingEscrowRecord) {
    const recordToVerify = targetRecord ?? pendingEscrow;
    if (!recordToVerify || !ESCROW_ADDRESS) return;
    setIsSubmitting(true);
    setSubmitStep("Retrying escrow verification...");
    setSubmitError("");

    try {
      if (!isAuthenticated) {
        setSubmitStep("Requesting wallet signature...");
        await reauthenticate();
      }

      const escrowRecord = await recordEscrowWithRetry({
        bountyId: recordToVerify.bountyId,
        txHash: recordToVerify.txHash,
        escrowAddress: ESCROW_ADDRESS,
        onRetry: (attempt) => {
          setSubmitStep(`Waiting for Blockfrost indexing... retry ${attempt}/9`);
        },
      });

      setPendingEscrows((prev) => prev.filter((r) => r.bountyId !== recordToVerify.bountyId));
      writePendingEscrowsToStorage(
        readPendingEscrowsFromStorage().filter((r) => r.bountyId !== recordToVerify.bountyId),
      );
      setCreatedTitle(escrowRecord.title || escrowRecord.bounty?.title || recordToVerify.title);
      setForm(initialForm);
      setPayoutType(PAYOUT_TYPE.Single);
      setMaxWinners(2);
      setPrizeRows([
        { rank: 1, ada: "" },
        { rank: 2, ada: "" },
      ]);
      setProjectLogoFile(null);
      setProjectLogoName("");
      localStorage.removeItem(DRAFT_STORAGE_KEY);

      if (escrowRecord.verification_pending) {
        toast.success(
          "Escrow transaction submitted",
          "Your transaction hash is saved. We will keep checking on-chain confirmation from your dashboard.",
        );
      } else {
        toast.success("Bounty funded", "The bounty has been funded and is now awaiting admin review.");
      }

      router.push("/dashboard");
    } catch (error) {
      const message = getErrorMessage(error, "Unable to verify escrow transaction yet.");
      toast.error("Escrow verification failed", message);
      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
      setSubmitStep("");
    }
  }

  function dismissPendingEscrow(bountyId?: string) {
    const targetRecord =
      (bountyId ? pendingEscrows.find((r) => r.bountyId === bountyId) : pendingEscrow) ?? null;
    if (!targetRecord) return;

    const confirmed =
      typeof window === "undefined" ||
      window.confirm(
        `Warning: Your escrow transaction has not been recorded on the server yet.\n\n` +
          `Bounty ID: ${targetRecord.bountyId}\n` +
          `Tx Hash: ${targetRecord.txHash}\n\n` +
          `Save this transaction hash or verify it from your Dashboard before dismissing. Dismissing removes the local recovery prompt.`,
      );
    if (!confirmed) return;

    setPendingEscrows((prev) => prev.filter((r) => r.bountyId !== targetRecord.bountyId));
    writePendingEscrowsToStorage(
      readPendingEscrowsFromStorage().filter((r) => r.bountyId !== targetRecord.bountyId),
    );
    setSubmitError("");
  }

  return {
    form,
    errors,
    updateField,
    handleLogoChange,
    projectLogoFile,
    projectLogoName,
    isDraftSaved,
    pendingEscrow,
    retryEscrowVerification,
    dismissPendingEscrow,
    payoutType,
    setPayoutType,
    maxWinners,
    setMaxWinners,
    prizeRows,
    setPrizeRows,
    isSubmitting,
    submitStep,
    submitError,
    createdTitle,
    showConfirmModal,
    setShowConfirmModal,
    handleSubmit,
    executeSubmit,
    amountBreakdown,
    rewardPreview,
    totalFundingPreview,
    projectNamePreview,
    displayType,
    todayDateValue,
  };
}
