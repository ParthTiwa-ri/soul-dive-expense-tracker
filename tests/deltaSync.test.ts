import { describe, it, expect } from 'vitest';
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

describe('Lightweight Delta Sync & Receipt Preservation', () => {
  it('excludes base64 receiptDataUrl from expense list GET, serves it via ?receiptFor=, and preserves it on metadata-only POST', async () => {
    const uuid = 'delta-exp-' + Date.now();
    const fakePhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

    // 1. Create expense with receipt photo
    const createRes = await postExpense({
      json: async () => ({
        clientUuid: uuid,
        amountPaise: 120000,
        currency: 'INR',
        description: 'Delta test bill',
        categoryId: 'cat-other-construction',
        phaseId: 'phase-construction',
        paymentMethod: 'cash',
        paymentDate: '2026-12-26',
        paidByUserId: '11111111-1111-1111-1111-111111111111',
        paidByName: 'कृष्ण मुरारी तिवारी',
        submittedByUserId: '11111111-1111-1111-1111-111111111111',
        submittedByName: 'कृष्ण मुरारी तिवारी',
        hasReceipt: true,
        receiptDataUrl: fakePhoto,
        deviceCreatedAt: new Date().toISOString(),
      }),
    } as any);
    expect(createRes.status).toBe(200);

    // 2. List GET excludes receiptDataUrl and includes serverTime + activeUuids
    const listRes = await getExpenses({ url: 'http://localhost:3000/api/sync/expenses' } as any);
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(typeof listData.serverTime).toBe('string');
    expect(Array.isArray(listData.activeUuids)).toBe(true);
    expect(listData.activeUuids).toContain(uuid);
    const row = listData.records.find((r: any) => (r.clientUuid || r.client_uuid) === uuid);
    expect(row).toBeDefined();
    expect(row.hasReceipt).toBe(true);
    expect(row.receiptDataUrl).toBeUndefined();

    // 3. On-demand receipt GET returns the exact base64 photo
    const receiptRes = await getExpenses({
      url: `http://localhost:3000/api/sync/expenses?receiptFor=${uuid}`,
    } as any);
    const receiptData = await receiptRes.json();
    expect(receiptData.receiptDataUrl).toBe(fakePhoto);

    // 4. Metadata-only update (hasReceipt: true, receiptDataUrl omitted) must NOT wipe the stored photo
    const editRes = await postExpense({
      json: async () => ({
        clientUuid: uuid,
        amountPaise: 120000,
        currency: 'INR',
        description: 'Delta test bill approved',
        categoryId: 'cat-other-construction',
        phaseId: 'phase-construction',
        paymentMethod: 'cash',
        paymentDate: '2026-12-26',
        paidByUserId: '11111111-1111-1111-1111-111111111111',
        paidByName: 'कृष्ण मुरारी तिवारी',
        submittedByUserId: '11111111-1111-1111-1111-111111111111',
        submittedByName: 'कृष्ण मुरारी तिवारी',
        verificationStatus: 'verified',
        hasReceipt: true,
        deviceCreatedAt: new Date().toISOString(),
      }),
    } as any);
    expect(editRes.status).toBe(200);

    const receiptAfterEdit = await (
      await getExpenses({
        url: `http://localhost:3000/api/sync/expenses?receiptFor=${uuid}`,
      } as any)
    ).json();
    expect(receiptAfterEdit.receiptDataUrl).toBe(fakePhoto);

    // 5. Explicitly clearing hasReceipt: false removes the photo
    await postExpense({
      json: async () => ({
        clientUuid: uuid,
        amountPaise: 120000,
        currency: 'INR',
        description: 'Delta test bill photo removed',
        categoryId: 'cat-other-construction',
        phaseId: 'phase-construction',
        paymentMethod: 'cash',
        paymentDate: '2026-12-26',
        paidByUserId: '11111111-1111-1111-1111-111111111111',
        paidByName: 'कृष्ण मुरारी तिवारी',
        submittedByUserId: '11111111-1111-1111-1111-111111111111',
        submittedByName: 'कृष्ण मुरारी तिवारी',
        hasReceipt: false,
        deviceCreatedAt: new Date().toISOString(),
      }),
    } as any);

    const receiptAfterClear = await (
      await getExpenses({
        url: `http://localhost:3000/api/sync/expenses?receiptFor=${uuid}`,
      } as any)
    ).json();
    expect(receiptAfterClear.receiptDataUrl).toBeNull();

    await deleteExpense({
      url: `http://localhost:3000/api/sync/expenses?clientUuid=${uuid}`,
    } as any);
  });

  it('excludes base64 receiptDataUrl from bank transfer list GET and includes activeUuids + serverTime', async () => {
    const uuid = 'delta-trf-' + Date.now();
    const accUuid = 'delta-acc-' + Date.now();
    const fakePhoto = 'data:image/jpeg;base64,/9j/TRANSFER==';

    await postAccount({
      json: async () => ({
        clientUuid: accUuid,
        name: 'Test Account',
        bankName: 'HDFC',
        accountLast4: '1234',
        isActive: true,
      }),
    } as any);

    const accList = await (await getAccounts()).json();
    expect(typeof accList.serverTime).toBe('string');
    expect(accList.activeUuids).toContain(accUuid);

    await postTransfer({
      json: async () => ({
        clientUuid: uuid,
        amountPaise: 500000,
        currency: 'INR',
        transferMode: 'upi',
        fromAccountName: 'Soul Dive Main Account',
        toAccountName: 'Test Account',
        transferDate: '2026-12-26',
        hasReceipt: true,
        receiptDataUrl: fakePhoto,
      }),
    } as any);

    const trfList = await (await getTransfers()).json();
    expect(typeof trfList.serverTime).toBe('string');
    expect(trfList.activeUuids).toContain(uuid);
    const row = trfList.records.find((r: any) => (r.clientUuid || r.client_uuid) === uuid);
    expect(row).toBeDefined();
    expect(row.receiptDataUrl).toBeUndefined();

    const receiptData = await (
      await getTransfers({
        url: `http://localhost:3000/api/sync/transfers?receiptFor=${uuid}`,
      } as any)
    ).json();
    expect(receiptData.receiptDataUrl).toBe(fakePhoto);

    await deleteTransfer({
      url: `http://localhost:3000/api/sync/transfers?clientUuid=${uuid}`,
    } as any);
    await deleteAccount({
      url: `http://localhost:3000/api/sync/bank-accounts?clientUuid=${accUuid}`,
    } as any);
  });
});
