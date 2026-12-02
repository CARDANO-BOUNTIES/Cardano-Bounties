-- ============================================================
-- Persistent Support / User-to-Admin Messaging Inbox
-- Allows posters and contributors to send structured inquiries
-- to admins and receive tracked replies (in-app + email).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  bounty_id    uuid REFERENCES public.bounties(id) ON DELETE SET NULL,
  category     text NOT NULL DEFAULT 'general'
    CHECK (category IN ('payout_issue', 'bounty_question', 'dispute', 'general')),
  subject      text NOT NULL,
  message      text NOT NULL,
  status       text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'replied', 'resolved')),
  admin_reply  text,
  replied_by   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  replied_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_messages_sender_created
  ON public.support_messages (sender_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_messages_status_created
  ON public.support_messages (status, created_at DESC);

ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;

