-- ============================================================
-- Harden Payout RPCs: Authorization, NULL Hash Guard,
-- Verified Address Provenance, Canonical Hash Normalization,
-- Idempotency, Concurrent Confirmation Locking, and Duplicate Tx Prevention
-- ============================================================

-- Ensure payout tracking columns exist even if earlier tracking migration was not applied
ALTER TABLE public.bounty_payout_allocations
  ADD COLUMN IF NOT EXISTS payout_address text,
  ADD COLUMN IF NOT EXISTS payout_address_source text,
  ADD COLUMN IF NOT EXISTS payout_submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_error text;

-- Track authenticated wallet verification of users.payment_address.
-- Legacy rows written by the old unauthenticated nonce endpoint remain NULL
-- until the contributor signs in again through /api/auth/verify.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS payment_address_verified_at timestamptz;

-- Preflight: stop if any duplicate non-cancelled transaction hashes exist
DO $$
DECLARE
  v_dup_summary text;
BEGIN
  SELECT string_agg(
    format('hash=%s count=%s ids=[%s]', norm_hash, dup_count, alloc_ids),
    '; '
  )
  INTO v_dup_summary
  FROM (
    SELECT
      lower(btrim(transaction_hash)) AS norm_hash,
      count(*) AS dup_count,
      string_agg(id::text, ', ' ORDER BY created_at, id) AS alloc_ids
    FROM public.bounty_payout_allocations
    WHERE transaction_hash IS NOT NULL
      AND status <> 'cancelled'
    GROUP BY lower(btrim(transaction_hash))
    HAVING count(*) > 1
  ) dupes;

  IF v_dup_summary IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot create unique index idx_allocations_unique_tx_hash; duplicate non-cancelled transaction_hash values found: %',
      v_dup_summary;
  END IF;
END;
$$;

-- Normalize existing transaction hashes to canonical lowercase
UPDATE public.bounty_payout_allocations
SET transaction_hash = lower(btrim(transaction_hash))
WHERE transaction_hash IS NOT NULL
  AND transaction_hash <> lower(btrim(transaction_hash));

-- Prevent duplicate non-cancelled allocation transaction hashes (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS idx_allocations_unique_tx_hash
  ON public.bounty_payout_allocations (lower(transaction_hash))
  WHERE transaction_hash IS NOT NULL AND status <> 'cancelled';

-- ============================================================
-- RPC: submit_allocation_payment
-- ============================================================
CREATE OR REPLACE FUNCTION public.submit_allocation_payment(
  p_allocation_id          uuid,
  p_tx_hash                text,
  p_admin_id               uuid,
  p_payout_address         text DEFAULT NULL,
  p_payout_address_source  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allocation    record;
  v_bounty_id     uuid;
  v_bounty_status text;
  v_finalized     boolean;
  v_is_admin      boolean;
  v_tx_hash       text;
BEGIN
  IF p_tx_hash IS NULL OR btrim(p_tx_hash) !~* '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'transaction_hash must be a 64 character hex transaction id');
  END IF;

  v_tx_hash := lower(btrim(p_tx_hash));

  SELECT EXISTS (
    SELECT 1 FROM public.users WHERE id = p_admin_id AND role = 'admin'
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Forbidden: administrator role required');
  END IF;

  SELECT bounty_id INTO v_bounty_id
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  -- Lock parent bounty before allocation row to match lock ordering across all payout RPCs
  SELECT status, winners_finalized
  INTO v_bounty_status, v_finalized
  FROM public.bounties
  WHERE id = v_bounty_id
  FOR UPDATE;

  SELECT * INTO v_allocation
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  IF v_allocation.status NOT IN ('pending', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only pending or failed allocations can be submitted for payout');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bounty_payout_allocations
    WHERE lower(transaction_hash) = v_tx_hash
      AND id <> p_allocation_id
      AND status <> 'cancelled'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Transaction hash has already been used for another allocation');
  END IF;

  IF NOT v_finalized OR v_bounty_status NOT IN ('payout_pending', 'partially_paid') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Bounty winners must be finalized and bounty must be in payout_pending or partially_paid status'
    );
  END IF;

  UPDATE public.bounty_payout_allocations
  SET status                = 'processing',
      transaction_hash      = v_tx_hash,
      paid_by               = p_admin_id,
      payout_address        = COALESCE(NULLIF(p_payout_address, ''), payout_address),
      payout_address_source = COALESCE(NULLIF(p_payout_address_source, ''), payout_address_source),
      payout_submitted_at   = now(),
      payout_confirmed_at   = NULL,
      payout_error          = NULL,
      updated_at            = now()
  WHERE id = p_allocation_id;

  RETURN jsonb_build_object(
    'ok',              true,
    'status',          'processing',
    'bounty_status',   v_bounty_status,
    'contributor_id',  v_allocation.contributor_id,
    'bounty_id',       v_allocation.bounty_id,
    'amount_lovelace', v_allocation.amount_lovelace
  );
END;
$$;

-- ============================================================
-- RPC: record_allocation_payment
-- ============================================================
DROP FUNCTION IF EXISTS public.record_allocation_payment(uuid, text, uuid, text, text);

CREATE OR REPLACE FUNCTION public.record_allocation_payment(
  p_allocation_id            uuid,
  p_tx_hash                  text,
  p_admin_id                 uuid,
  p_payout_address           text DEFAULT NULL,
  p_payout_address_source    text DEFAULT NULL,
  p_expected_amount_lovelace bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allocation      record;
  v_bounty_id       uuid;
  v_bounty_status   text;
  v_finalized       boolean;
  v_pending_count   integer;
  v_new_status      text;
  v_is_admin        boolean;
  v_tx_hash         text;
  v_constraint_name text;
BEGIN
  IF p_tx_hash IS NULL OR btrim(p_tx_hash) !~* '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'transaction_hash must be a 64 character hex transaction id');
  END IF;

  v_tx_hash := lower(btrim(p_tx_hash));

  SELECT EXISTS (
    SELECT 1 FROM public.users WHERE id = p_admin_id AND role = 'admin'
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Forbidden: administrator role required');
  END IF;

  SELECT bounty_id INTO v_bounty_id
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  -- Lock parent bounty before allocation row to serialize concurrent confirmations
  -- and maintain consistent lock ordering across all payout RPCs
  SELECT status, winners_finalized
  INTO v_bounty_status, v_finalized
  FROM public.bounties
  WHERE id = v_bounty_id
  FOR UPDATE;

  SELECT * INTO v_allocation
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  -- Idempotent handling for already-paid allocations with the same normalized hash
  IF v_allocation.status = 'paid' THEN
    IF lower(btrim(COALESCE(v_allocation.transaction_hash, ''))) = v_tx_hash THEN
      RETURN jsonb_build_object(
        'ok',               true,
        'already_recorded', true,
        'status',           'paid',
        'bounty_status',    v_bounty_status,
        'contributor_id',   v_allocation.contributor_id,
        'bounty_id',        v_allocation.bounty_id,
        'amount_lovelace',  v_allocation.amount_lovelace
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation is already paid with a different transaction hash');
  END IF;

  IF v_allocation.status NOT IN ('pending', 'processing', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only unpaid allocations can be confirmed');
  END IF;

  -- Reject if allocation amount changed since on-chain verification
  IF p_expected_amount_lovelace IS NOT NULL
     AND v_allocation.amount_lovelace <> p_expected_amount_lovelace THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation amount changed after on-chain verification');
  END IF;

  -- Require matching hash when confirming an in-flight processing allocation
  IF v_allocation.status = 'processing'
     AND v_allocation.transaction_hash IS NOT NULL
     AND lower(btrim(v_allocation.transaction_hash)) <> v_tx_hash THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Transaction hash does not match the processing allocation transaction hash');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bounty_payout_allocations
    WHERE lower(transaction_hash) = v_tx_hash
      AND id <> p_allocation_id
      AND status <> 'cancelled'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Transaction hash has already been used for another allocation');
  END IF;

  IF NOT v_finalized OR v_bounty_status NOT IN ('payout_pending', 'partially_paid') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Bounty winners must be finalized and bounty must be in payout_pending or partially_paid status'
    );
  END IF;

  BEGIN
    UPDATE public.bounty_payout_allocations
    SET status                = 'paid',
        transaction_hash      = v_tx_hash,
        paid_by               = p_admin_id,
        paid_at               = now(),
        payout_address        = COALESCE(NULLIF(p_payout_address, ''), payout_address),
        payout_address_source = COALESCE(NULLIF(p_payout_address_source, ''), payout_address_source),
        payout_submitted_at   = COALESCE(payout_submitted_at, now()),
        payout_confirmed_at   = now(),
        payout_error          = NULL,
        updated_at            = now()
    WHERE id = p_allocation_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'idx_allocations_unique_tx_hash' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Transaction hash has already been used for another allocation');
      END IF;
      RAISE;
  END;

  UPDATE public.submissions
  SET status           = 'paid',
      paid_at          = now(),
      transaction_hash = v_tx_hash,
      updated_at       = now()
  WHERE id = v_allocation.submission_id;

  SELECT COUNT(*) INTO v_pending_count
  FROM public.bounty_payout_allocations
  WHERE bounty_id = v_allocation.bounty_id
    AND status NOT IN ('paid', 'cancelled');

  v_new_status := CASE WHEN v_pending_count = 0 THEN 'completed' ELSE 'partially_paid' END;

  UPDATE public.bounties
  SET status         = v_new_status,
      payout_tx_hash = v_tx_hash,
      updated_at     = now()
  WHERE id = v_allocation.bounty_id;

  RETURN jsonb_build_object(
    'ok',              true,
    'status',          'paid',
    'bounty_status',   v_new_status,
    'contributor_id',  v_allocation.contributor_id,
    'bounty_id',       v_allocation.bounty_id,
    'amount_lovelace', v_allocation.amount_lovelace
  );
END;
$$;

-- ============================================================
-- RPC: cancel_bounty_allocation
-- Mutually exclusive with payout address reservation:
-- rejects cancellation once payout_address has been reserved.
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_bounty_allocation(
  p_allocation_id uuid,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_bounty_id  uuid;
  v_allocation record;
  v_bounty     record;
  v_is_admin   boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.users WHERE id = p_admin_id AND role = 'admin'
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Forbidden: administrator role required');
  END IF;

  SELECT bounty_id INTO v_bounty_id
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  SELECT status, winners_finalized INTO v_bounty
  FROM public.bounties
  WHERE id = v_bounty_id
  FOR UPDATE;

  SELECT * INTO v_allocation
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF v_allocation.payout_address IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation has a reserved payout address and cannot be cancelled');
  END IF;

  IF v_allocation.status <> 'pending' OR v_bounty.status <> 'in_review' OR v_bounty.winners_finalized THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation cannot be cancelled');
  END IF;

  UPDATE public.bounty_payout_allocations
  SET status     = 'cancelled',
      updated_at = now()
  WHERE id = p_allocation_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Restrict execution to trusted backend service role only
REVOKE ALL ON FUNCTION public.submit_allocation_payment(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_allocation_payment(uuid, text, uuid, text, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_allocation_payment(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_bounty_allocation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_allocation_payment(uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_allocation_payment(uuid, text, uuid, text, text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_bounty_allocation(uuid, uuid) TO service_role;
