import { describe, it, expect } from "vitest";
import { mergeLoadedAllocations } from "../payoutState";
import type { Allocation } from "../types";

const makeAlloc = (overrides: Partial<Allocation>): Allocation => ({
  id: "alloc-1",
  bounty_id: "bounty-1",
  submission_id: "sub-1",
  contributor_id: "user-1",
  amount_lovelace: 50_000_000,
  rank: 1,
  status: "pending",
  transaction_hash: null,
  paid_at: null,
  created_at: "2026-11-26T00:00:00Z",
  ...overrides,
});

describe("mergeLoadedAllocations", () => {
  it("preserves local paid status and tx hash when a stale in-flight load resolves with pending", () => {
    const localState: Allocation[] = [
      makeAlloc({ id: "alloc-1", status: "paid", transaction_hash: "a".repeat(64) }),
      makeAlloc({ id: "alloc-2", rank: 2, status: "pending", transaction_hash: null }),
    ];

    // Stale server snapshot captured before alloc-1 was marked paid
    const staleLoaded: Allocation[] = [
      makeAlloc({ id: "alloc-1", status: "pending", transaction_hash: null }),
      makeAlloc({ id: "alloc-2", rank: 2, status: "pending", transaction_hash: null }),
    ];

    const merged = mergeLoadedAllocations(localState, staleLoaded);

    expect(merged[0].status).toBe("paid");
    expect(merged[0].transaction_hash).toBe("a".repeat(64));
    expect(merged[1].status).toBe("pending");
  });

  it("uses server allocations directly when no local allocations are paid", () => {
    const localState: Allocation[] = [
      makeAlloc({ id: "alloc-1", status: "pending" }),
    ];
    const freshLoaded: Allocation[] = [
      makeAlloc({ id: "alloc-1", status: "paid", transaction_hash: "b".repeat(64) }),
    ];

    const merged = mergeLoadedAllocations(localState, freshLoaded);
    expect(merged[0].status).toBe("paid");
    expect(merged[0].transaction_hash).toBe("b".repeat(64));
  });
});

