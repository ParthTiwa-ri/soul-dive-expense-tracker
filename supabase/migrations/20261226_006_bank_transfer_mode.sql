-- ====================================================================
-- Soul Dive Water Park — Bank Transfer Mode & Account UPI ID
-- Strictly additive migration: zero changes to existing expenses tables
-- ====================================================================

ALTER TABLE public.bank_transfers
  ADD COLUMN IF NOT EXISTS transfer_mode TEXT NOT NULL DEFAULT 'bank_transfer';

ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS upi_id TEXT;
