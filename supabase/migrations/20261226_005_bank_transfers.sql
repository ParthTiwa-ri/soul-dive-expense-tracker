-- ====================================================================
-- Soul Dive Water Park — Isolated Bank-to-Bank Transfers Module
-- Additive migration: creates completely separate bank_accounts and
-- bank_transfers tables without modifying existing expenses tables.
-- ====================================================================

-- 1. Saved Bank Accounts table (managed inside Manu/Owner Transfers tab)
CREATE TABLE IF NOT EXISTS bank_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_uuid UUID NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bank_name TEXT,
    account_last4 TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by_user_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 2. Bank-to-Bank Transfers table (100% isolated from expenses ledger)
CREATE TABLE IF NOT EXISTS bank_transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_uuid UUID NOT NULL UNIQUE,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    from_account_id TEXT,
    from_account_name TEXT NOT NULL,
    to_account_id TEXT,
    to_account_name TEXT NOT NULL,
    transfer_date DATE NOT NULL DEFAULT CURRENT_DATE,
    transfer_time TIME,
    reference_no TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    recorded_by_user_id TEXT,
    recorded_by_name TEXT,
    device_created_at TIMESTAMPTZ,
    has_receipt BOOLEAN NOT NULL DEFAULT false,
    receipt_data_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- 3. Indexes for fast filtering (client_uuid already has a unique B-tree index)
CREATE INDEX IF NOT EXISTS idx_bank_accounts_is_active ON bank_accounts(is_active);
CREATE INDEX IF NOT EXISTS idx_bank_transfers_date ON bank_transfers(transfer_date);
CREATE INDEX IF NOT EXISTS idx_bank_transfers_status ON bank_transfers(status);
CREATE INDEX IF NOT EXISTS idx_bank_transfers_from_account ON bank_transfers(from_account_name);
CREATE INDEX IF NOT EXISTS idx_bank_transfers_to_account ON bank_transfers(to_account_name);

-- 4. Enable Row-Level Security (RLS) matching offline-sync app policies (idempotent, zero DROP statements)
ALTER TABLE bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_transfers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_accounts' AND policyname = 'Allow select bank_accounts') THEN
    CREATE POLICY "Allow select bank_accounts" ON bank_accounts FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_accounts' AND policyname = 'Allow insert bank_accounts') THEN
    CREATE POLICY "Allow insert bank_accounts" ON bank_accounts FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_accounts' AND policyname = 'Allow update bank_accounts') THEN
    CREATE POLICY "Allow update bank_accounts" ON bank_accounts FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_accounts' AND policyname = 'Allow delete bank_accounts') THEN
    CREATE POLICY "Allow delete bank_accounts" ON bank_accounts FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_transfers' AND policyname = 'Allow select bank_transfers') THEN
    CREATE POLICY "Allow select bank_transfers" ON bank_transfers FOR SELECT USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_transfers' AND policyname = 'Allow insert bank_transfers') THEN
    CREATE POLICY "Allow insert bank_transfers" ON bank_transfers FOR INSERT WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_transfers' AND policyname = 'Allow update bank_transfers') THEN
    CREATE POLICY "Allow update bank_transfers" ON bank_transfers FOR UPDATE USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_transfers' AND policyname = 'Allow delete bank_transfers') THEN
    CREATE POLICY "Allow delete bank_transfers" ON bank_transfers FOR DELETE USING (true);
  END IF;
END $$;

-- 5. Enable Supabase Realtime WebSocket broadcasts for multi-device transfer sync
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'bank_transfers'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE bank_transfers;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'bank_accounts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE bank_accounts;
  END IF;
END $$;

ALTER TABLE bank_transfers REPLICA IDENTITY FULL;
ALTER TABLE bank_accounts REPLICA IDENTITY FULL;
