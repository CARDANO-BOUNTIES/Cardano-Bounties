import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/toast/ToastProvider";
import { authFetch } from "@/lib/api";
import { releaseBountyPayout } from "@/lib/cardano/transactions/bountyEscrow";
import { useAppWallet } from "@/components/wallet/WalletProvider";
import { shortId } from "@/lib/formatters";
import { LOVELACE_PER_ADA } from "@/lib/bountyContract";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import type {
  Allocation,
  AllocationDraft,
  AllocationStatus,
  Bounty,
  BountySubmission,
  DashboardResponse,
} from "./types";
import { rewardToLovelace } from "./types";
import { mergeLoadedAllocations } from "./payoutState";

type PayoutAttemptRecord = {
  status: "reserved" | "submitted";
  txHash?: string;
  payoutAddress?: string | null;
};

const PAYOUT_ATTEMPTS_STORAGE_KEY = "cb_admin_payout_attempts";

function readPayoutAttemptsFromStorage(): Record<string, PayoutAttemptRecord> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PAYOUT_ATTEMPTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, PayoutAttemptRecord>)
      : {};
  } catch {
    return {};
  }
}

function writePayoutAttemptsToStorage(attempts: Record<string, PayoutAttemptRecord>) {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(attempts).length === 0) {
      window.localStorage.removeItem(PAYOUT_ATTEMPTS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PAYOUT_ATTEMPTS_STORAGE_KEY, JSON.stringify(attempts));
    }
  } catch {
    // Ignore storage quota or security errors; in-memory state remains active
  }
}

export function usePayoutsWorkspace() {
  const toast = useToast();
  const { wallet, address } = useAppWallet();

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "needs_allocation" | "ready_to_pay" | "partially_paid" | "completed">("all");
  const [sortCol, setSortCol] = useState<"title" | "status">("status");
  const [sortDesc, setSortDesc] = useState(true);
  const [reviewingBountyId, setReviewingBountyId] = useState<string | null>(null);
  const [reopeningBountyId, setReopeningBountyId] = useState<string | null>(null);
  const [allocationDrafts, setAllocationDrafts] = useState<Record<string, AllocationDraft>>({});
  const [allocatingSubmissionId, setAllocatingSubmissionId] = useState<string | null>(null);
  const [finalizingBountyId, setFinalizingBountyId] = useState<string | null>(null);
  const [cancellingAllocationId, setCancellingAllocationId] = useState<string | null>(null);
  const [editingAllocationId, setEditingAllocationId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<AllocationDraft>({});

  // Allocation release modal state
  const [selectedAlloc, setSelectedAlloc] = useState<Allocation | null>(null);
  const [selectedBounty, setSelectedBounty] = useState<Bounty | null>(null);
  const [txHash, setTxHash] = useState("");
  const [resolvingAddress, setResolvingAddress] = useState(false);
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);
  const [resolvedSource, setResolvedSource] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isExecutingOnChain, setIsExecutingOnChain] = useState(false);
  const [executionStep, setExecutionStep] = useState("");
  const [payoutAttempts, setPayoutAttempts] = useState<Record<string, PayoutAttemptRecord>>(
    () => readPayoutAttemptsFromStorage(),
  );
  const [refreshErrorBountyId, setRefreshErrorBountyId] = useState<string | null>(null);
  const resolveTokenRef = useRef(0);
  const expandAttemptRef = useRef<Record<string, number>>({});

  // Bounty expand/collapse
  const [expandedBountyIds, setExpandedBountyIds] = useState<Set<string>>(new Set());

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      const dashRes = await authFetch("/api/dashboard/admin", { headers: { Accept: "application/json" } });
      const dash = (await dashRes.json()) as DashboardResponse;
      if (!dashRes.ok) throw new Error(dash.error || "Unable to load dashboard.");
      setData(dash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load payouts.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load allocations separately per bounty when expanded
  const loadAllocations = useCallback(async (bountyId: string) => {
    const res = await authFetch(`/api/admin/allocations?bounty_id=${bountyId}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(payload.error || "Unable to load allocations.");
    }
    return (await res.json()) as Allocation[];
  }, []);

  const toggleExpand = useCallback(
    async (bounty: Bounty) => {
      const next = new Set(expandedBountyIds);
      if (next.has(bounty.id)) {
        expandAttemptRef.current[bounty.id] = (expandAttemptRef.current[bounty.id] ?? 0) + 1;
        next.delete(bounty.id);
        setExpandedBountyIds(next);
        return;
      }
      const attempt = (expandAttemptRef.current[bounty.id] ?? 0) + 1;
      expandAttemptRef.current[bounty.id] = attempt;
      next.add(bounty.id);
      setExpandedBountyIds(next);
      // Reload allocations on expand so collapsed/re-expanded rows stay fresh
      try {
        const allocs = await loadAllocations(bounty.id);
        if (expandAttemptRef.current[bounty.id] !== attempt) return;
        setRefreshErrorBountyId((prev) => (prev === bounty.id ? null : prev));
        setData((prev) => {
          if (!prev) return prev;
          const updateBountyList = (list: Bounty[] | undefined) => (list ?? []).map((b) =>
            b.id === bounty.id
              ? { ...b, allocations: mergeLoadedAllocations(b.allocations, allocs) }
              : b,
          );
          return {
            ...prev,
            queues: {
              ...prev.queues,
              bounties: updateBountyList(prev.queues.bounties),
              in_review_bounties: updateBountyList(prev.queues.in_review_bounties),
            },
          };
        });
      } catch (err) {
        if (expandAttemptRef.current[bounty.id] !== attempt) return;
        if (!bounty.allocations) {
          setExpandedBountyIds((prev) => {
            const reverted = new Set(prev);
            reverted.delete(bounty.id);
            return reverted;
          });
        }
        toast.error("Load failed", err instanceof Error ? err.message : "Unable to load allocations.");
      }
    },
    [expandedBountyIds, loadAllocations, toast],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadData(), 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  // Bounties eligible for payout management
  const payoutBounties = useMemo(() => {
    const bountiesById = new Map<string, Bounty>();
    for (const bounty of data?.queues.bounties ?? []) bountiesById.set(bounty.id, bounty);
    for (const bounty of data?.queues.in_review_bounties ?? []) {
      bountiesById.set(bounty.id, { ...bountiesById.get(bounty.id), ...bounty });
    }

    const PAYOUT_STATUSES = ["in_review", "payout_pending", "partially_paid", "completed"];
    let list = [...bountiesById.values()].filter((b) => {
      const hasApprovedSubmission = (b.submissions ?? []).some((submission) => submission.status === "approved");
      return PAYOUT_STATUSES.includes(b.status) || (b.status === "open" && hasApprovedSubmission);
    });

    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((b) => b.title.toLowerCase().includes(q));
    }

    if (filter === "needs_allocation") {
      list = list.filter((b) => {
        if (b.winners_finalized) return false;
        if (b.status === "in_review") return true;
        if (b.status === "open") {
          return (b.submissions ?? []).some((sub) => sub.status === "approved");
        }
        return false;
      });
    }
    if (filter === "ready_to_pay")     list = list.filter((b) => b.status === "payout_pending");
    if (filter === "partially_paid")   list = list.filter((b) => b.status === "partially_paid");
    if (filter === "completed")        list = list.filter((b) => b.status === "completed");

    list.sort((a, b) => {
      const cmp = sortCol === "title"
        ? a.title.localeCompare(b.title)
        : a.status.localeCompare(b.status);
      return sortDesc ? -cmp : cmp;
    });

    return list;
  }, [data, search, filter, sortCol, sortDesc]);

  const handleSort = (col: typeof sortCol) => {
    if (sortCol === col) {
      setSortDesc(!sortDesc);
    } else {
      setSortCol(col);
      setSortDesc(true);
    }
  };

  const startReview = async (bounty: Bounty) => {
    setReviewingBountyId(bounty.id);
    try {
      const res = await authFetch(`/api/admin/bounties/${bounty.id}/start-review`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to start review.");

      toast.success("Review started", "The bounty is now ready for winner allocation.");
      setData((prev) => {
        if (!prev) return prev;

        const updateBountyList = (list: Bounty[] | undefined) =>
          (list ?? []).map((item) => item.id === bounty.id ? { ...item, status: "in_review" } : item);
        const updatedInReviewBounties = updateBountyList(prev.queues.in_review_bounties);
        const hasInReviewCopy = updatedInReviewBounties.some((item) => item.id === bounty.id);

        return {
          ...prev,
          queues: {
            ...prev.queues,
            bounties: updateBountyList(prev.queues.bounties),
            in_review_bounties: hasInReviewCopy
              ? updatedInReviewBounties
              : [...updatedInReviewBounties, { ...bounty, status: "in_review" }],
          },
        };
      });
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to start review.");
    } finally {
      setReviewingBountyId(null);
    }
  };

  const reopenBounty = async (bounty: Bounty) => {
    setReopeningBountyId(bounty.id);
    try {
      const res = await authFetch(`/api/admin/bounties/${bounty.id}/reopen`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to reopen bounty.");

      toast.success("Bounty reopened", "The bounty is open to new submissions again.");
      setData((prev) => {
        if (!prev) return prev;
        const updateBountyList = (list: Bounty[] | undefined) =>
          (list ?? []).map((item) => item.id === bounty.id ? { ...item, status: "open" } : item);

        return {
          ...prev,
          queues: {
            ...prev.queues,
            bounties: updateBountyList(prev.queues.bounties),
            in_review_bounties: (prev.queues.in_review_bounties ?? []).filter((item) => item.id !== bounty.id),
          },
        };
      });
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to reopen bounty.");
    } finally {
      setReopeningBountyId(null);
    }
  };

  const updateBountyAllocations = (bountyId: string, allocations: Allocation[], status?: string, winnersFinalized?: boolean) => {
    setData((prev) => {
      if (!prev) return prev;
      const updateBountyList = (list: Bounty[] | undefined) =>
        (list ?? []).map((item) =>
          item.id === bountyId
            ? {
                ...item,
                allocations,
                status: status ?? item.status,
                winners_finalized: winnersFinalized ?? item.winners_finalized,
              }
            : item,
        );

      return {
        ...prev,
        queues: {
          ...prev.queues,
          bounties: updateBountyList(prev.queues.bounties),
          in_review_bounties: updateBountyList(prev.queues.in_review_bounties),
        },
      };
    });
  };

  const getAllocationDefaults = (bounty: Bounty, unallocatedIndex: number) => {
    const activeAllocations = (bounty.allocations ?? []).filter((allocation) => allocation.status !== "cancelled");
    const usedRanks = new Set(activeAllocations.map((allocation) => allocation.rank).filter((rank): rank is number => Boolean(rank)));
    const sortedPrizes = [...(bounty.prize_structure ?? [])].sort((a, b) => a.rank - b.rank);
    const freePrizes = sortedPrizes.filter((prize) => !usedRanks.has(prize.rank));
    const nextPrize = freePrizes[unallocatedIndex] ?? null;
    const maxWinners = Math.max(1, Number(bounty.max_winners || 1));
    const rewardLovelace = rewardToLovelace(bounty.reward_amount);

    if (bounty.payout_type === "manual_split") {
      if (!nextPrize) {
        return {
          amountLovelace: 0,
          rank: null,
        };
      }
      return {
        amountLovelace: nextPrize.amount_lovelace,
        rank: nextPrize.rank,
      };
    }

    if (bounty.payout_type === "equal_split") {
      const base = Math.floor(rewardLovelace / maxWinners);
      const remainder = rewardLovelace % maxWinners;
      const freeRanks = Array.from({ length: maxWinners }, (_, i) => i + 1).filter((r) => !usedRanks.has(r));
      const targetRank = freeRanks[unallocatedIndex] ?? null;
      if (!targetRank) {
        return {
          amountLovelace: 0,
          rank: null,
        };
      }
      return {
        amountLovelace: targetRank === 1 ? base + remainder : base,
        rank: targetRank,
      };
    }

    return {
      amountLovelace: rewardLovelace,
      rank: null,
    };
  };

  const getDraftKey = (bountyId: string, submissionId: string) => `${bountyId}:${submissionId}`;

  const validateAllocationInput = (amountLovelace: number, rank: number | null) => {
    if (!Number.isInteger(amountLovelace) || amountLovelace <= 0) {
      toast.error("Invalid amount", "Enter a positive ADA amount for this allocation.");
      return false;
    }

    if (rank !== null && (!Number.isInteger(rank) || rank < 1)) {
      toast.error("Invalid rank", "Rank must be a positive whole number.");
      return false;
    }

    return true;
  };

  const refreshBountyAllocationsOnly = async (bountyId: string, status?: string, winnersFinalized?: boolean) => {
    try {
      const allocations = await loadAllocations(bountyId);
      setRefreshErrorBountyId((prev) => (prev === bountyId ? null : prev));
      updateBountyAllocations(bountyId, allocations, status, winnersFinalized);
      return true;
    } catch {
      setRefreshErrorBountyId(bountyId);
      toast.error(
        "Saved, but refresh failed",
        "Your change was saved on the server, but refreshing the allocation list failed. Retry refreshing allocations.",
      );
      return false;
    }
  };

  const createAllocation = async (
    bounty: Bounty,
    submission: BountySubmission,
    defaults: { amountLovelace: number; rank: number | null },
  ) => {
    const draft = allocationDrafts[getDraftKey(bounty.id, submission.id)] ?? {};
    const amountAda = draft.amountAda?.trim() || String(defaults.amountLovelace / LOVELACE_PER_ADA);
    const amountLovelace = rewardToLovelace(amountAda);
    const isMultiWinner = bounty.payout_type === "manual_split" || bounty.payout_type === "equal_split";

    let rank: number | null;
    if (draft.rank === undefined) {
      rank = defaults.rank;
    } else {
      const trimmedRank = draft.rank.trim();
      rank = trimmedRank ? Number(trimmedRank) : null;
    }

    if (isMultiWinner && (rank === null || !Number.isInteger(rank) || rank < 1)) {
      toast.error("Rank required", "Select an available prize rank before creating this allocation.");
      return;
    }

    if (!validateAllocationInput(amountLovelace, rank)) return;

    setAllocatingSubmissionId(submission.id);
    try {
      const res = await authFetch("/api/admin/allocations", {
        method: "POST",
        headers: { Accept: "application/json" },
        body: JSON.stringify({
          bounty_id: bounty.id,
          submission_id: submission.id,
          amount_lovelace: amountLovelace,
          rank,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to create allocation.");

      const createdAlloc: Allocation = payload.allocation ?? {
        id: payload.allocation_id ?? payload.id ?? `temp-${submission.id}`,
        bounty_id: bounty.id,
        submission_id: submission.id,
        contributor_id: submission.contributor_id ?? "",
        amount_lovelace: amountLovelace,
        rank,
        status: "pending",
      };
      updateBountyAllocations(bounty.id, [
        ...(bounty.allocations ?? []).filter((a) => a.id !== createdAlloc.id),
        createdAlloc,
      ]);
      toast.success("Allocation created", "The approved submission is now queued for payout allocation.");

      await refreshBountyAllocationsOnly(bounty.id);
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to create allocation.");
    } finally {
      setAllocatingSubmissionId(null);
    }
  };

  const finalizeWinners = async (bounty: Bounty) => {
    setFinalizingBountyId(bounty.id);
    try {
      const res = await authFetch(`/api/admin/bounties/${bounty.id}/finalize-winners`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to finalize winners.");

      updateBountyAllocations(bounty.id, bounty.allocations ?? [], "payout_pending", true);
      toast.success("Winners finalized", "This bounty is now ready for payout.");

      await refreshBountyAllocationsOnly(bounty.id, "payout_pending", true);
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to finalize winners.");
    } finally {
      setFinalizingBountyId(null);
    }
  };

  const cancelAllocation = async (alloc: Allocation, bounty: Bounty) => {
    setCancellingAllocationId(alloc.id);
    try {
      const res = await authFetch(`/api/admin/allocations/${alloc.id}`, {
        method: "DELETE",
        headers: { Accept: "application/json" },
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to cancel allocation.");

      updateBountyAllocations(
        bounty.id,
        (bounty.allocations ?? []).filter((a) => a.id !== alloc.id),
      );
      toast.success("Allocation cancelled", "The allocation has been removed.");

      await refreshBountyAllocationsOnly(bounty.id);
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to cancel allocation.");
    } finally {
      setCancellingAllocationId(null);
    }
  };

  const saveEditAllocation = async (alloc: Allocation, bounty: Bounty) => {
    const amountAda = editDraft.amountAda?.trim();
    if (!amountAda) { toast.error("Invalid amount", "Enter a positive ADA amount."); return; }
    const amountLovelace = rewardToLovelace(amountAda);
    const rank = editDraft.rank?.trim() ? Number(editDraft.rank.trim()) : alloc.rank;

    if (!validateAllocationInput(amountLovelace, rank ?? null)) return;
    try {
      const res = await authFetch(`/api/admin/allocations/${alloc.id}`, {
        method: "PATCH",
        headers: { Accept: "application/json" },
        body: JSON.stringify({ amount_lovelace: amountLovelace, rank }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Unable to update allocation.");

      updateBountyAllocations(
        bounty.id,
        (bounty.allocations ?? []).map((a) =>
          a.id === alloc.id ? { ...a, amount_lovelace: amountLovelace, rank } : a,
        ),
      );
      setEditingAllocationId(null);
      setEditDraft({});
      toast.success("Allocation updated", "The allocation has been saved.");

      await refreshBountyAllocationsOnly(bounty.id);
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to update allocation.");
    }
  };

  // ── Release payment handlers ──────────────────────────────
  const openReleaseModal = (alloc: Allocation, bounty: Bounty) => {
    const requestToken = ++resolveTokenRef.current;
    const existingAttempt = payoutAttempts[alloc.id];
    const initialAddress = alloc.payout_address || existingAttempt?.payoutAddress || null;
    setSelectedAlloc(alloc);
    setSelectedBounty(bounty);
    setTxHash(existingAttempt?.txHash ?? "");
    setResolvedAddress(initialAddress);
    setResolvedSource(alloc.payout_address ? "reserved" : null);
    setResolveError(null);

    if (alloc.payout_address) {
      return;
    }
    
    const stake = alloc.users?.stake_address;
    if (stake) {
      setResolvingAddress(true);
      authFetch(`/api/users/resolve-address?stake=${encodeURIComponent(stake)}`)
        .then(async (res) => {
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(payload.error || "Failed to resolve payment address");
          }
          if (resolveTokenRef.current !== requestToken) return;
          setResolvedAddress(payload.payment_address || null);
          setResolvedSource(payload.source || "blockfrost");
        })
        .catch((err) => {
          if (resolveTokenRef.current !== requestToken) return;
          setResolveError(err instanceof Error ? err.message : "Unable to resolve payment address.");
        })
        .finally(() => {
          if (resolveTokenRef.current !== requestToken) return;
          setResolvingAddress(false);
        });
    } else {
      setResolveError("Contributor stake address is missing.");
    }
  };

  const resetModalState = () => {
    resolveTokenRef.current += 1;
    setSelectedAlloc(null);
    setSelectedBounty(null);
    setTxHash("");
    setResolvingAddress(false);
    setResolvedAddress(null);
    setResolvedSource(null);
    setResolveError(null);
  };

  const closeModal = () => {
    if (isExecutingOnChain || isSubmitting) return;
    resetModalState();
  };

  useEscapeKey(closeModal, Boolean(selectedAlloc) && !isExecutingOnChain && !isSubmitting);

  // Optimistic update after successful payout
  const markAllocPaid = (allocId: string, hash: string, newBountyStatus?: string) => {
    setData((prev) => {
      if (!prev) return prev;
      const updateBountyList = (list: Bounty[] | undefined) =>
        (list ?? []).map((b) => {
          if (!b.allocations) return b;
          const hasAlloc = b.allocations.some((a) => a.id === allocId);
          if (hasAlloc) {
            expandAttemptRef.current[b.id] = (expandAttemptRef.current[b.id] ?? 0) + 1;
          }
          const updatedAllocs = b.allocations.map((a) =>
            a.id === allocId ? { ...a, status: "paid" as AllocationStatus, transaction_hash: hash } : a,
          );
          const bountyStatus = (hasAlloc && newBountyStatus) ? newBountyStatus : b.status;
          return { ...b, allocations: updatedAllocs, status: bountyStatus };
        });
      return {
        ...prev,
        queues: {
          ...prev.queues,
          bounties: updateBountyList(prev.queues.bounties),
          in_review_bounties: updateBountyList(prev.queues.in_review_bounties),
        },
      };
    });
  };

  const savePayoutAttempt = (allocId: string, record: PayoutAttemptRecord) => {
    setPayoutAttempts((prev) => {
      const next = { ...prev, [allocId]: record };
      writePayoutAttemptsToStorage(next);
      return next;
    });
  };

  const clearPayoutAttempt = (allocId: string) => {
    setPayoutAttempts((prev) => {
      if (!(allocId in prev)) return prev;
      const next = { ...prev };
      delete next[allocId];
      writePayoutAttemptsToStorage(next);
      return next;
    });
  };

  const clearReservedAttempt = () => {
    if (!selectedAlloc) return;
    const existingAttempt = payoutAttempts[selectedAlloc.id];
    if (!existingAttempt || existingAttempt.status !== "reserved" || existingAttempt.txHash) {
      return;
    }
    const confirmed =
      typeof window === "undefined" ||
      window.confirm(
        "Confirm that the wallet operation has stopped and no payout transaction was submitted before clearing this reservation.",
      );
    if (!confirmed) return;
    clearPayoutAttempt(selectedAlloc.id);
    toast.info("Reservation cleared", "You can now start a new payout attempt.");
  };

  const recordManualPayout = async () => {
    if (!selectedAlloc) return;
    if (!txHash.trim()) {
      toast.error("Validation error", "Provide a 64-character transaction hash.");
      return;
    }
    const effectiveAddress =
      resolvedAddress || payoutAttempts[selectedAlloc.id]?.payoutAddress || undefined;
    setIsSubmitting(true);
    try {
      const res = await authFetch("/api/admin/release-payment", {
        method: "POST",
        body: JSON.stringify({
          allocation_id: selectedAlloc.id,
          transaction_hash: txHash.trim(),
          ...(effectiveAddress ? { payout_address: effectiveAddress } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Action failed.");
      clearPayoutAttempt(selectedAlloc.id);
      toast.success("Payout recorded", "Allocation marked as paid.");
      markAllocPaid(selectedAlloc.id, txHash.trim(), payload.bounty_status);
      resetModalState();
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to record payout.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const executeOnChainPayout = async () => {
    if (!selectedAlloc || !selectedBounty) return;
    const existingAttempt = payoutAttempts[selectedAlloc.id];
    if (existingAttempt) {
      toast.error(
        "Payout attempt already active",
        existingAttempt.txHash
          ? "An on-chain payout was already submitted for this allocation. Use Record Manual Payout to finish recording."
          : "A payout attempt was already reserved for this allocation. Confirm it did not send funds before retrying.",
      );
      return;
    }
    if (!wallet || !address) {
      toast.error("Wallet required", "Connect a wallet to execute on-chain payouts.");
      return;
    }
    const recipientAddress = resolvedAddress;
    if (!recipientAddress) {
      toast.error("Address missing", "Could not resolve a payment address for the contributor.");
      return;
    }
    if (!selectedBounty.escrow_tx_hash) {
      toast.error("Data missing", "Bounty escrow transaction hash is missing.");
      return;
    }

    setIsExecutingOnChain(true);
    let txSubmitted = false;
    try {
      // Reserve and lock the recipient address on the server before broadcasting
      const reserveRes = await authFetch("/api/admin/reserve-payout", {
        method: "POST",
        body: JSON.stringify({ allocation_id: selectedAlloc.id }),
      });
      const reservePayload = (await reserveRes.json().catch(() => ({}))) as {
        payout_address?: string;
        error?: string;
      };
      if (!reserveRes.ok || !reservePayload.payout_address) {
        throw new Error(reservePayload.error || "Unable to reserve contributor payout address.");
      }

      const authoritativeAddress = reservePayload.payout_address;
      setResolvedAddress(authoritativeAddress);

      // Reserve allocation durably in browser storage before invoking wallet transaction
      savePayoutAttempt(selectedAlloc.id, {
        status: "reserved",
        payoutAddress: authoritativeAddress,
      });

      toast.info("Building transaction", "Preparing payout transaction...");
      // Payouts are intentionally funded from the connected admin payout wallet
      // (the poster-to-escrow UTxO is not consumed here).
      const newTxHash = await releaseBountyPayout({
        wallet,
        recipientAddress: authoritativeAddress,
        lovelace: Number(selectedAlloc.amount_lovelace),
      });
      txSubmitted = true;
      savePayoutAttempt(selectedAlloc.id, {
        status: "submitted",
        txHash: newTxHash,
        payoutAddress: authoritativeAddress,
      });
      setTxHash(newTxHash);
      toast.success("Transaction submitted", `Tx: ${shortId(newTxHash)}`);

      const maxAttempts = 10;
      const retryDelayMs = 6000;
      let recorded = false;
      let lastErrorMsg = "";

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        setExecutionStep(
          attempt === 1
            ? "Verifying transaction on-chain..."
            : `Waiting for Blockfrost confirmation... (${attempt}/${maxAttempts})`,
        );
        try {
          const res = await authFetch("/api/admin/release-payment", {
            method: "POST",
            body: JSON.stringify({
              allocation_id: selectedAlloc.id,
              transaction_hash: newTxHash,
            }),
          });
          const payload = await res.json().catch(() => ({}));
          if (res.ok) {
            clearPayoutAttempt(selectedAlloc.id);
            toast.success("Payout complete", "Allocation recorded as paid.");
            markAllocPaid(selectedAlloc.id, newTxHash, payload.bounty_status);
            resetModalState();
            recorded = true;
            break;
          }

          lastErrorMsg = payload.error || "Backend recording failed.";
          if (res.status !== 425) {
            break;
          }
        } catch {
          lastErrorMsg = "Network error while recording payout.";
        }

        if (attempt < maxAttempts) {
          await new Promise((resolve) => window.setTimeout(resolve, retryDelayMs));
        }
      }

      if (!recorded) {
        toast.error(
          "Confirmation still pending",
          `${lastErrorMsg} Click 'Record Manual Payout' in a few seconds to finish recording.`,
        );
      }
    } catch (err) {
      if (!txSubmitted) {
        // Wallet failed or user cancelled before sending funds; safe to release reservation
        clearPayoutAttempt(selectedAlloc.id);
      }
      toast.error("Execution failed", err instanceof Error ? err.message : "Could not execute on-chain payout.");
    } finally {
      setIsExecutingOnChain(false);
      setExecutionStep("");
    }
  };

  return {
    isLoading,
    error,
    search,
    setSearch,
    filter,
    setFilter,
    sortCol,
    sortDesc,
    handleSort,
    payoutBounties,
    loadData,
    // Expanded state
    expandedBountyIds,
    toggleExpand,
    // Allocation drafts & edits
    allocationDrafts,
    setAllocationDrafts,
    getDraftKey,
    editingAllocationId,
    setEditingAllocationId,
    editDraft,
    setEditDraft,
    saveEditAllocation,
    // Actions & loading states
    reviewingBountyId,
    startReview,
    reopeningBountyId,
    reopenBounty,
    allocatingSubmissionId,
    createAllocation,
    finalizingBountyId,
    finalizeWinners,
    cancellingAllocationId,
    cancelAllocation,
    getAllocationDefaults,
    // Payment Modal state & actions
    selectedAlloc,
    selectedBounty,
    txHash,
    setTxHash,
    resolvingAddress,
    resolvedAddress,
    resolvedSource,
    resolveError,
    isSubmitting,
    isExecutingOnChain,
    executionStep,
    hasUnrecordedOnChainHash: Boolean(selectedAlloc && payoutAttempts[selectedAlloc.id]?.txHash),
    hasReservedAttempt: Boolean(
      selectedAlloc &&
        payoutAttempts[selectedAlloc.id]?.status === "reserved" &&
        !payoutAttempts[selectedAlloc.id]?.txHash,
    ),
    clearReservedAttempt,
    refreshErrorBountyId,
    retryRefreshAllocations: refreshBountyAllocationsOnly,
    openReleaseModal,
    closeModal,
    recordManualPayout,
    executeOnChainPayout,
  };
}

