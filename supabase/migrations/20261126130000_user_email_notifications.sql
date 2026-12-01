-- ============================================================
-- User Email & Notification Preferences
-- Adds optional verified email and opt-out flag to public.users
-- so wallet-authenticated users can receive email alerts.
-- ============================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_verification_token text,
  ADD COLUMN IF NOT EXISTS email_verification_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_notifications_enabled boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_users_email_verification_token
  ON public.users (email_verification_token)
  WHERE email_verification_token IS NOT NULL;

