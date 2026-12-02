-- ============================================================
-- Poster Submission Ranking
-- Allows bounty posters to recommend a prize rank (1..N)
-- when recommending approval for multi-winner bounties.
-- ============================================================

ALTER TABLE public.submissions
  ADD COLUMN IF NOT EXISTS poster_recommended_rank integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'submissions_poster_recommended_rank_positive'
  ) THEN
    ALTER TABLE public.submissions
      ADD CONSTRAINT submissions_poster_recommended_rank_positive
      CHECK (poster_recommended_rank IS NULL OR poster_recommended_rank >= 1);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_unique_poster_rank
  ON public.submissions (bounty_id, poster_recommended_rank)
  WHERE poster_recommended_rank IS NOT NULL
    AND poster_review_status = 'recommended_approval'
    AND status NOT IN ('rejected', 'cancelled');

