import { describe, it, expect } from 'vitest';
import { fetchAllSupabasePages } from '../src/lib/supabasePagination';
import {
  POST as postExpense,
  GET as getExpenses,
  DELETE as deleteExpense,
} from '../src/app/api/sync/expenses/route';
import {
  POST as postTransfer,
  GET as getTransfers,
  DELETE as deleteTransfer,
} from '../src/app/api/sync/transfers/route';
import {
  POST as postAccount,
  GET as getAccounts,
  DELETE as deleteAccount,
} from '../src/app/api/sync/bank-accounts/route';

describe('Scaling: Pagination, Truncated Guard, and Soft-Delete Tombstones', () => {
  it('fetchAllSupabasePages reads across multiple pages deterministically without truncation', async () => {
    const dataset = Array.from({ length: 2350 }, (_, i) => ({ id: i + 1 }));
    let calls = 0;

    const result = await fetchAllSupabasePages(
      async (from, to) => {
        calls++;
        return { data: dataset.slice(from, to + 1), error: null };
      },
      1000,
      10
    );

    expect(calls).toBe(3);
    expect(result.error).toBeNull();
    expect(result.truncated).toBe(false);
    expect(result.rows.length).toBe(2350);
  });

  it('fetchAllSupabasePages flags truncated=true when maxPages ceiling is hit', async () => {
    const dataset = Array.from({ length: 5000 }, (_, i) => ({ id: i + 1 }));

    const result = await fetchAllSupabasePages(
      async (from, to) => ({ data: dataset.slice(from, to + 1), error: null }),
      1000,
      2
    );

    expect(result.truncated).toBe(true);
    expect(result.rows.length).toBe(2000);
  });

  it('soft-delete tombstones exclude voided rows from full GET, clear photos, and deliver tombstones in delta GET without activeUuids', async () => {
    const uuid = 'tomb-exp-' + Date.now();
    const beforeIso = new Date(Date.now() - 5000).toISOString();

    await postExpense({
      json: async () => ({
        clientUuid: uuid,
        amountPaise: 75000,
        currency: 'INR',
        description: 'Tombstone expense',
        categoryId: 'cat-other-construction',
        phaseId: 'phase-construction',
        paymentMethod: 'cash',
        paymentDate: '2026-12-26',
        paidByUserId: '11111111-1111-1111-1111-111111111111',
        paidByName: 'कृष्ण मुरारी तिवारी',
        submittedByUserId: '11111111-1111-1111-1111-111111111111',
        submittedByName: 'कृष्ण मुरारी तिवारी',
        hasReceipt: true,
        receiptDataUrl: 'data:image/jpeg;base64,AAAA',
        deviceCreatedAt: new Date().toISOString(),
      }),
    } as any);

    await deleteExpense({
      url: `http://localhost:3000/api/sync/expenses?clientUuid=${uuid}`,
    } as any);

    // Full pull excludes deleted row
    const fullData = await (await getExpenses()).json();
    expect(fullData.records.find((r: any) => r.clientUuid === uuid)).toBeUndefined();
    expect(fullData.activeUuids).not.toContain(uuid);

    // Receipt photo is cleared on tombstone
    const photoData = await (
      await getExpenses({ url: `http://localhost:3000/api/sync/expenses?receiptFor=${uuid}` } as any)
    ).json();
    expect(photoData.receiptDataUrl).toBeNull();

    // Delta pull with ?tombstones=1 delivers tombstone directly and omits activeUuids
    const deltaData = await (
      await getExpenses({
        url: `http://localhost:3000/api/sync/expenses?since=${encodeURIComponent(beforeIso)}&tombstones=1`,
      } as any)
    ).json();
    expect(deltaData.delta).toBe(true);
    expect(deltaData.tombstones).toBe(true);
    expect(deltaData.activeUuids).toBeUndefined();
    const tomb = deltaData.records.find((r: any) => r.clientUuid === uuid);
    expect(tomb).toBeDefined();
    expect(tomb.status).toBe('voided');
    expect(tomb.hasReceipt).toBe(false);

    // Legacy delta pull (no tombstones=1) still returns activeUuids so old clients never wipe IndexedDB
    const legacyDelta = await (
      await getExpenses({
        url: `http://localhost:3000/api/sync/expenses?since=${encodeURIComponent(beforeIso)}`,
      } as any)
    ).json();
    expect(legacyDelta.tombstones).toBe(false);
    expect(Array.isArray(legacyDelta.activeUuids)).toBe(true);
    expect(legacyDelta.activeUuids).not.toContain(uuid);
  });

  it('soft-delete tombstones work for bank transfers and bank accounts', async () => {
    const accUuid = 'tomb-acc-' + Date.now();
    const trfUuid = 'tomb-trf-' + Date.now();
    const beforeIso = new Date(Date.now() - 5000).toISOString();

    await postAccount({
      json: async () => ({ clientUuid: accUuid, name: 'Temp Bank', isActive: true }),
    } as any);
    await postTransfer({
      json: async () => ({
        clientUuid: trfUuid,
        amountPaise: 100000,
        fromAccountName: 'Soul Dive Main Account',
        toAccountName: 'Temp Bank',
        transferDate: '2026-12-26',
        hasReceipt: true,
        receiptDataUrl: 'data:image/jpeg;base64,BBBB',
      }),
    } as any);

    await deleteTransfer({
      url: `http://localhost:3000/api/sync/transfers?clientUuid=${trfUuid}`,
    } as any);
    await deleteAccount({
      url: `http://localhost:3000/api/sync/bank-accounts?clientUuid=${accUuid}`,
    } as any);

    const trfDelta = await (
      await getTransfers({
        url: `http://localhost:3000/api/sync/transfers?since=${encodeURIComponent(beforeIso)}&tombstones=1`,
      } as any)
    ).json();
    expect(trfDelta.tombstones).toBe(true);
    expect(trfDelta.activeUuids).toBeUndefined();
    expect(trfDelta.records.find((r: any) => r.clientUuid === trfUuid)?.status).toBe('voided');

    const accDelta = await (
      await getAccounts({
        url: `http://localhost:3000/api/sync/bank-accounts?since=${encodeURIComponent(beforeIso)}&tombstones=1`,
      } as any)
    ).json();
    expect(accDelta.tombstones).toBe(true);
    expect(accDelta.activeUuids).toBeUndefined();
    expect(accDelta.records.find((r: any) => r.clientUuid === accUuid)?.isActive).toBe(false);
  });
});
