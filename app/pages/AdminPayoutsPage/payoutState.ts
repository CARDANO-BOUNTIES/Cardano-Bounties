import type { Allocation } from "./types";

/**
 * Merges freshly loaded allocations from the server with local state,
 * preserving any allocation already confirmed as "paid" locally so a
 * stale in-flight GET response cannot revert a paid allocation back to pending.
 */
export function mergeLoadedAllocations(
  existingAllocs: Allocation[] | undefined,
  loadedAllocs: Allocation[],
): Allocation[] {
  if (!existingAllocs || existingAllocs.length === 0) {
    return loadedAllocs;
  }

  const localPaidById = new Map(
    existingAllocs
      .filter((alloc) => alloc.status === "paid")
      .map((alloc) => [alloc.id, alloc]),
  );

  if (localPaidById.size === 0) {
    return loadedAllocs;
  }

  return loadedAllocs.map((alloc) => {
    const localPaid = localPaidById.get(alloc.id);
    if (!localPaid) return alloc;
    return {
      ...alloc,
      status: "paid",
      transaction_hash: localPaid.transaction_hash ?? alloc.transaction_hash,
    };
  });
}

