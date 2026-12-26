import { describe, it, expect } from 'vitest';
import {
  canAccessBankTransfers,
  rupeesToPaise,
  formatShortDateDDMMYY,
  escapeHtml,
  escapeCsvCell,
  validateBankTransferInput,
  buildBankTransfersCsv,
  formatTransferModeLabel,
  formatBankAccountLabel,
} from '../src/lib/bankTransferUtils';
import { BankTransfer } from '../src/types';

describe('Bank Transfers Isolation & Utilities', () => {
  it('gates access strictly to owner (Manu) and super_admin', () => {
    expect(canAccessBankTransfers('owner')).toBe(true);
    expect(canAccessBankTransfers('super_admin')).toBe(true);
    expect(canAccessBankTransfers('contributor')).toBe(false);
    expect(canAccessBankTransfers('viewer')).toBe(false);
    expect(canAccessBankTransfers('manager')).toBe(false);
  });

  it('converts INR values cleanly to integer paise without floating point drift', () => {
    expect(rupeesToPaise('100')).toBe(10000);
    expect(rupeesToPaise('19.99')).toBe(1999);
    expect(rupeesToPaise('1,25,000.50')).toBe(12500050);
    expect(rupeesToPaise('0')).toBeNull();
    expect(rupeesToPaise('-50')).toBeNull();
    expect(rupeesToPaise('')).toBeNull();
  });

  it('formats YYYY-MM-DD dates to DD/MM/YY', () => {
    expect(formatShortDateDDMMYY('2026-12-26')).toBe('26/12/26');
    expect(formatShortDateDDMMYY('2026-01-05')).toBe('05/01/26');
  });

  it('validates bank transfer inputs properly', () => {
    const valid = validateBankTransferInput({
      amountRupees: '50000',
      fromAccountName: 'HDFC Current',
      toAccountName: 'SBI Savings',
      transferDate: '2026-12-26',
    });
    expect(valid).toEqual({ valid: true, amountPaise: 5000000 });

    const sameAccount = validateBankTransferInput({
      amountRupees: '1000',
      fromAccountName: 'HDFC Current',
      toAccountName: 'hdfc current',
      transferDate: '2026-12-26',
    });
    expect(sameAccount.valid).toBe(false);

    const badAmount = validateBankTransferInput({
      amountRupees: '0',
      fromAccountName: 'HDFC',
      toAccountName: 'SBI',
      transferDate: '2026-12-26',
    });
    expect(badAmount.valid).toBe(false);

    const badDate = validateBankTransferInput({
      amountRupees: '500',
      fromAccountName: 'HDFC',
      toAccountName: 'SBI',
      transferDate: '26/12/26',
    });
    expect(badDate.valid).toBe(false);
  });

  it('escapes HTML and CSV special characters safely', () => {
    expect(escapeHtml('<script>"test"&\'x\'</script>')).toBe(
      '&lt;script&gt;&quot;test&quot;&amp;&#39;x&#39;&lt;/script&gt;'
    );
    expect(escapeCsvCell('HDFC "Main", Branch')).toBe('"HDFC ""Main"", Branch"');
  });

  it('builds valid UTF-8 BOM CSV with DD/MM/YY dates', () => {
    const sample: BankTransfer[] = [
      {
        clientUuid: 'trf-1',
        amountPaise: 2500050,
        currency: 'INR',
        fromAccountName: 'HDFC Current',
        toAccountName: 'SBI Savings',
        transferDate: '2026-12-26',
        referenceNo: 'UTR123456',
        notes: 'Working capital',
        status: 'active',
        recordedByUserId: '22222222-2222-2222-2222-222222222222',
        recordedByName: 'Manu Shukla',
        deviceCreatedAt: '2026-12-26T09:00:00.000Z',
        syncStatus: 'synced',
        hasReceipt: true,
      },
    ];
    const csv = buildBankTransfersCsv(sample);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Date,To Account,Mode,Amount (INR),Reference / UTR,Notes,Has Screenshot');
    expect(csv).toContain('26/12/26,"SBI Savings","Bank",25000.50,"UTR123456","Working capital",Yes');
  });

  it('formats transfer modes and UPI account labels', () => {
    expect(formatTransferModeLabel('upi', false)).toBe('UPI');
    expect(formatTransferModeLabel('cheque', false)).toBe('Cheque');
    expect(formatTransferModeLabel(undefined, false)).toBe('Bank');
    expect(formatBankAccountLabel({ name: 'Rahul', upiId: 'rahul@okaxis' })).toBe('Rahul (rahul@okaxis)');
    expect(formatBankAccountLabel({ name: 'HDFC', accountLast4: '4821', upiId: 'hdfc@okaxis' })).toBe('HDFC (•4821)');
  });
});
