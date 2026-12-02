-- ============================================================
-- Allow Prize Allocations While Multi-Winner Bounties Are Open
-- Keeps multi-winner bounties open to new contributions until
-- all winner slots are filled, review is manually started, or
-- the bounty deadline passes.
-- ============================================================

CREATE OR REPLACE FUNCTION public.create_bounty_allocation(
  p_bounty_id     uuid,
  p_submission_id uuid,
  p_amount        bigint,
  p_rank          integer,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_bounty        record;
  v_reward_lv     bigint;
  v_current_total bigint;
  v_contributor   uuid;
BEGIN
  SELECT * INTO v_bounty
  FROM public.bounties
  WHERE id = p_bounty_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Bounty not found');
  END IF;

  IF v_bounty.status NOT IN ('open', 'in_review') OR v_bounty.winners_finalized THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Bounty must be open or in_review and not yet finalized');
  END IF;

  -- Validate submission belongs to this bounty and is approved
  SELECT contributor_id INTO v_contributor
  FROM public.submissions
  WHERE id = p_submission_id
    AND bounty_id = p_bounty_id
    AND status = 'approved';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Submission not found, does not belong to this bounty, or is not approved');
  END IF;

  v_reward_lv := ROUND(v_bounty.reward_amount * 1000000)::bigint;

  SELECT COALESCE(SUM(amount_lovelace), 0) INTO v_current_total
  FROM public.bounty_payout_allocations
  WHERE bounty_id = p_bounty_id
    AND status != 'cancelled';

  IF v_current_total + p_amount > v_reward_lv THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', format(
        'Allocation would exceed reward pool. Current: %s, Adding: %s, Pool: %s (lovelace)',
        v_current_total, p_amount, v_reward_lv
      )
    );
  END IF;

  INSERT INTO public.bounty_payout_allocations
    (bounty_id, submission_id, contributor_id, amount_lovelace, rank, allocated_by)
  VALUES
    (p_bounty_id, p_submission_id, v_contributor, p_amount, p_rank, p_admin_id);

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.update_bounty_allocation(
  p_allocation_id uuid,
  p_amount        bigint,
  p_rank          integer,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_alloc  record;
  v_reward bigint;
  v_total  bigint;
BEGIN
  SELECT * INTO v_alloc
  FROM public.bounty_payout_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation not found');
  END IF;

  -- Confirm bounty is still editable
  SELECT ROUND(reward_amount * 1000000)::bigint INTO v_reward
  FROM public.bounties
  WHERE id = v_alloc.bounty_id
    AND status IN ('open', 'in_review')
    AND NOT winners_finalized;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Bounty is not editable');
  END IF;

  SELECT COALESCE(SUM(amount_lovelace), 0) INTO v_total
  FROM public.bounty_payout_allocations
  WHERE bounty_id = v_alloc.bounty_id
    AND status != 'cancelled'
    AND id != p_allocation_id;

  IF v_total + p_amount > v_reward THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Updated amount would exceed reward pool');
  END IF;

  UPDATE public.bounty_payout_allocations
  SET amount_lovelace = p_amount,
      rank = p_rank,
      updated_at = now()
  WHERE id = p_allocation_id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_bounty_allocation(
  p_allocation_id uuid,
  p_admin_id      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.bounty_payout_allocations
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = p_allocation_id
    AND status = 'pending'
    AND bounty_id IN (
      SELECT id FROM public.bounties
      WHERE status IN ('open', 'in_review')
        AND NOT winners_finalized
    );

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Allocation cannot be cancelled');
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

