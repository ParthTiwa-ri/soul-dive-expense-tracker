import { BankAccount, BankTransfer, BankTransferMode, UserRole } from '@/types';

/**
 * Default source bank account stored silently on every new transfer so the UI
 * stays ultra-simple while keeping the database schema 100% unchanged.
 */
export const DEFAULT_SOURCE_ACCOUNT_NAME = 'Soul Dive Main Account';

export function formatTransferModeLabel(
  mode: BankTransferMode | undefined,
  isHindi = false
): string {
  if (mode === 'upi') return 'UPI';
  if (mode === 'cheque') return isHindi ? 'चेक' : 'Cheque';
  return isHindi ? 'बैंक' : 'Bank';
}

/**
 * Checks whether a profile role can view and manage the isolated Bank Transfers tab.
 * Matches existing owner-gated tab convention (Manu Shukla + Super Admin).
 * Contributor (Krishna Murari Tiwari) can never access this tab.
 */
export function canAccessBankTransfers(role: UserRole): boolean {
  return role === 'owner' || role === 'super_admin';
}

/**
 * Converts a rupee string/number input into strictly integer paise.
 * Returns null if invalid or non-positive.
 */
export function rupeesToPaise(input: string | number): number | null {
  const cleaned = typeof input === 'string' ? input.replace(/,/g, '').trim() : String(input);
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  const paise = Math.round(num * 100);
  return paise > 0 ? paise : null;
}

/**
 * Formats ISO date string YYYY-MM-DD into DD/MM/YY for exports & compact display.
 */
export function formatShortDateDDMMYY(dateStr: string): string {
  if (!dateStr) return '';
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const [, yyyy, mm, dd] = match;
    return `${dd}/${mm}/${yyyy.slice(-2)}`;
  }
  return dateStr;
}

/**
 * Escapes HTML special characters for safe PDF statement rendering.
 */
export function escapeHtml(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes a value for RFC-4180 CSV output.
 */
export function escapeCsvCell(value: string | number | undefined | null): string {
  const str = String(value ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Display label for a saved bank account, e.g. "HDFC Current (•4821)" or "Rahul (rahul@okaxis)".
 */
export function formatBankAccountLabel(
  account: Pick<BankAccount, 'name' | 'bankName' | 'accountLast4' | 'upiId'>
): string {
  const base = account.name.trim();
  const last4 = account.accountLast4?.trim();
  const upi = account.upiId?.trim();
  if (last4) return `${base} (•${last4})`;
  if (upi) return `${base} (${upi})`;
  return base;
}

/**
 * Validates bank transfer form fields before saving.
 */
export function validateBankTransferInput(input: {
  amountRupees: string | number;
  fromAccountName: string;
  toAccountName: string;
  transferDate: string;
}): { valid: true; amountPaise: number } | { valid: false; errorEn: string; errorHi: string } {
  const amountPaise = rupeesToPaise(input.amountRupees);
  if (!amountPaise) {
    return {
      valid: false,
      errorEn: 'Please enter a valid amount greater than ₹0.',
      errorHi: 'कृपया ₹0 से अधिक सही रकम दर्ज करें।',
    };
  }

  const fromName = input.fromAccountName.trim();
  const toName = input.toAccountName.trim();

  if (!fromName) {
    return {
      valid: false,
      errorEn: 'Please select or add the source (From) bank account.',
      errorHi: 'कृपया पैसा भेजने वाला (From) बैंक खाता चुनें।',
    };
  }

  if (!toName) {
    return {
      valid: false,
      errorEn: 'Please select or add the destination (To) bank account.',
      errorHi: 'कृपया पैसा पाने वाला (To) बैंक खाता चुनें।',
    };
  }

  if (fromName.toLowerCase() === toName.toLowerCase()) {
    return {
      valid: false,
      errorEn: 'From and To bank accounts must be different.',
      errorHi: 'दोनों बैंक खाते अलग-अलग होने चाहिए।',
    };
  }

  if (!input.transferDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.transferDate)) {
    return {
      valid: false,
      errorEn: 'Please choose a valid transfer date.',
      errorHi: 'कृपया सही तारीख चुनें।',
    };
  }

  return { valid: true, amountPaise };
}

/**
 * Builds CSV text (with UTF-8 BOM for Excel) from bank transfers only.
 * All transfers originate from the default main account, so the sheet stays focused on recipient accounts.
 */
export function buildBankTransfersCsv(transfers: BankTransfer[]): string {
  const headers = [
    'Date',
    'To Account',
    'Mode',
    'Amount (INR)',
    'Reference / UTR',
    'Notes',
    'Has Screenshot',
  ];

  const rows = transfers.map((t) => [
    formatShortDateDDMMYY(t.transferDate),
    escapeCsvCell(t.toAccountName),
    escapeCsvCell(formatTransferModeLabel(t.transferMode, false)),
    (t.amountPaise / 100).toFixed(2),
    escapeCsvCell(t.referenceNo || ''),
    escapeCsvCell(t.notes || ''),
    t.hasReceipt ? 'Yes' : 'No',
  ]);

  return '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}
