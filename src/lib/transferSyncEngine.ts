import { db } from './db';
import { BankAccount, BankTransfer } from '@/types';
import { supabase } from './supabase';
import { getTodayIST } from './constants';

const localTransferBroadcast =
  typeof window !== 'undefined' && 'BroadcastChannel' in window
    ? new BroadcastChannel('souldive_transfer_sync')
    : null;

export function broadcastTransferChange() {
  if (typeof window === 'undefined') return;
  try {
    localTransferBroadcast?.postMessage({ type: 'transfer_updated', timestamp: Date.now() });
  } catch {}
  if (supabase) {
    try {
      const channel = supabase.channel('bank_transfers_live_shared');
      channel.send({
        type: 'broadcast',
        event: 'transfer_updated',
        payload: { timestamp: Date.now() },
      });
    } catch {}
  }
}

export function broadcastTransferDelete(clientUuid: string) {
  if (typeof window === 'undefined') return;
  try {
    localTransferBroadcast?.postMessage({ type: 'transfer_deleted', clientUuid, timestamp: Date.now() });
  } catch {}
  if (supabase) {
    try {
      const channel = supabase.channel('bank_transfers_live_shared');
      channel.send({
        type: 'broadcast',
        event: 'transfer_deleted',
        payload: { clientUuid, timestamp: Date.now() },
      });
    } catch {}
  }
}

export async function deleteRemoteBankTransfer(clientUuid: string): Promise<boolean> {
  broadcastTransferDelete(clientUuid);
  if (typeof window === 'undefined' || !navigator.onLine) return false;
  try {
    const res = await fetch(`/api/sync/transfers?clientUuid=${encodeURIComponent(clientUuid)}`, {
      method: 'DELETE',
    });
    broadcastTransferChange();
    return res.ok;
  } catch (err) {
    console.warn('Failed to delete remote bank transfer:', err);
    return false;
  }
}

export async function deleteRemoteBankAccount(clientUuid: string): Promise<boolean> {
  if (typeof window === 'undefined' || !navigator.onLine) return false;
  try {
    const res = await fetch(`/api/sync/bank-accounts?clientUuid=${encodeURIComponent(clientUuid)}`, {
      method: 'DELETE',
    });
    broadcastTransferChange();
    return res.ok;
  } catch (err) {
    console.warn('Failed to delete remote bank account:', err);
    return false;
  }
}

export async function pullRemoteBankAccounts(): Promise<number> {
  if (typeof window === 'undefined' || !navigator.onLine) return 0;
  try {
    const response = await fetch('/api/sync/bank-accounts');
    if (!response.ok) return 0;

    const data = await response.json();
    const remoteRecords = data.records || [];
    if (!Array.isArray(remoteRecords)) return 0;

    let pulledCount = 0;
    const remoteUuids = new Set(
      remoteRecords.map((r: any) => r.clientUuid || r.client_uuid).filter(Boolean)
    );

    for (const r of remoteRecords) {
      const clientUuid = r.clientUuid || r.client_uuid;
      if (!clientUuid) continue;

      if (r.is_active === false || r.isActive === false) {
        await db.bankAccounts.delete(clientUuid);
        continue;
      }

      const existing = await db.bankAccounts.get(clientUuid);
      const remoteName = r.name || '';
      const remoteBankName = r.bank_name !== undefined ? r.bank_name : r.bankName;
      const remoteLast4 = r.account_last4 !== undefined ? r.account_last4 : r.accountLast4;
      const remoteUpiId = r.upi_id !== undefined ? r.upi_id : r.upiId;

      if (!existing) {
        const acc: BankAccount = {
          id: r.id,
          clientUuid,
          name: remoteName,
          bankName: remoteBankName || undefined,
          accountLast4: remoteLast4 || undefined,
          upiId: remoteUpiId || undefined,
          isActive: true,
          createdByUserId: r.created_by_user_id || r.createdByUserId,
          createdAt: r.created_at || r.createdAt || new Date().toISOString(),
          updatedAt: r.updated_at || r.updatedAt,
          syncStatus: 'synced',
        };
        await db.bankAccounts.put(acc);
        pulledCount++;
      } else if (existing.syncStatus === 'synced') {
        const hasChanged =
          (remoteName && remoteName !== existing.name) ||
          (remoteBankName ?? undefined) !== existing.bankName ||
          (remoteLast4 ?? undefined) !== existing.accountLast4 ||
          (remoteUpiId ?? undefined) !== existing.upiId;
        if (hasChanged) {
          await db.bankAccounts.update(clientUuid, {
            id: r.id || existing.id,
            name: remoteName || existing.name,
            bankName: remoteBankName || undefined,
            accountLast4: remoteLast4 || undefined,
            upiId: remoteUpiId || undefined,
            updatedAt: r.updated_at || r.updatedAt,
          });
          pulledCount++;
        }
      }
    }

    if (data.source === 'supabase') {
      const localSynced = await db.bankAccounts.filter((a) => a.syncStatus === 'synced').toArray();
      for (const acc of localSynced) {
        if (!remoteUuids.has(acc.clientUuid)) {
          await db.bankAccounts.delete(acc.clientUuid);
          pulledCount++;
        }
      }
    }

    return pulledCount;
  } catch (err) {
    console.warn('Failed to pull bank accounts:', err);
    return 0;
  }
}

export async function pullRemoteBankTransfers(): Promise<number> {
  if (typeof window === 'undefined' || !navigator.onLine) return 0;
  try {
    const response = await fetch('/api/sync/transfers');
    if (!response.ok) return 0;

    const data = await response.json();
    const remoteRecords = data.records || [];
    if (!Array.isArray(remoteRecords)) return 0;

    let pulledCount = 0;
    const remoteUuids = new Set(
      remoteRecords.map((r: any) => r.clientUuid || r.client_uuid).filter(Boolean)
    );

    for (const r of remoteRecords) {
      const clientUuid = r.clientUuid || r.client_uuid;
      if (!clientUuid) continue;

      if (r.status === 'voided') {
        await db.bankTransfers.delete(clientUuid);
        continue;
      }

      const existing = await db.bankTransfers.get(clientUuid);
      const remoteAmount = Number(r.amountPaise ?? r.amount_paise);
      const remoteMode = r.transferMode ?? r.transfer_mode ?? 'bank_transfer';
      const remoteFrom = r.fromAccountName ?? r.from_account_name ?? '';
      const remoteTo = r.toAccountName ?? r.to_account_name ?? '';
      const remoteDate = r.transferDate ?? r.transfer_date ?? getTodayIST();
      const remoteTime = r.transferTime ?? r.transfer_time;
      const remoteRef = r.referenceNo !== undefined ? r.referenceNo : r.reference_no;
      const remoteNotes = r.notes;
      const remoteHasReceipt =
        r.hasReceipt !== undefined
          ? Boolean(r.hasReceipt)
          : r.has_receipt !== undefined
          ? Boolean(r.has_receipt)
          : undefined;
      const remoteReceiptUrl = r.receiptDataUrl !== undefined ? r.receiptDataUrl : r.receipt_data_url;

      if (!existing) {
        const trf: BankTransfer = {
          id: r.id,
          clientUuid,
          amountPaise: remoteAmount,
          currency: r.currency || 'INR',
          transferMode: remoteMode,
          fromAccountId: r.fromAccountId ?? r.from_account_id ?? undefined,
          fromAccountName: remoteFrom,
          toAccountId: r.toAccountId ?? r.to_account_id ?? undefined,
          toAccountName: remoteTo,
          transferDate: remoteDate,
          transferTime: remoteTime || undefined,
          referenceNo: remoteRef || undefined,
          notes: remoteNotes || undefined,
          status: r.status || 'active',
          recordedByUserId: r.recordedByUserId ?? r.recorded_by_user_id ?? '',
          recordedByName: r.recordedByName ?? r.recorded_by_name ?? 'Manu Shukla',
          deviceCreatedAt: r.deviceCreatedAt ?? r.device_created_at ?? r.created_at ?? new Date().toISOString(),
          serverCreatedAt: r.serverCreatedAt ?? r.created_at,
          syncStatus: 'synced',
          hasReceipt: Boolean(remoteHasReceipt),
          receiptDataUrl: remoteReceiptUrl || undefined,
        };
        await db.bankTransfers.put(trf);
        pulledCount++;
      } else if (existing.syncStatus === 'synced') {
        const hasChanged =
          (remoteAmount > 0 && remoteAmount !== existing.amountPaise) ||
          (remoteMode && remoteMode !== (existing.transferMode || 'bank_transfer')) ||
          (remoteFrom && remoteFrom !== existing.fromAccountName) ||
          (remoteTo && remoteTo !== existing.toAccountName) ||
          (remoteDate && remoteDate !== existing.transferDate) ||
          (remoteRef || undefined) !== existing.referenceNo ||
          (remoteNotes || undefined) !== existing.notes ||
          (remoteHasReceipt !== undefined && remoteHasReceipt !== existing.hasReceipt) ||
          (remoteReceiptUrl || undefined) !== existing.receiptDataUrl;

        if (hasChanged) {
          await db.bankTransfers.update(clientUuid, {
            id: r.id || existing.id,
            amountPaise: remoteAmount > 0 ? remoteAmount : existing.amountPaise,
            transferMode: remoteMode,
            fromAccountId: r.fromAccountId ?? r.from_account_id ?? existing.fromAccountId,
            fromAccountName: remoteFrom || existing.fromAccountName,
            toAccountId: r.toAccountId ?? r.to_account_id ?? existing.toAccountId,
            toAccountName: remoteTo || existing.toAccountName,
            transferDate: remoteDate || existing.transferDate,
            transferTime: remoteTime || existing.transferTime,
            referenceNo: remoteRef || undefined,
            notes: remoteNotes || undefined,
            hasReceipt: remoteHasReceipt !== undefined ? remoteHasReceipt : existing.hasReceipt,
            receiptDataUrl: remoteReceiptUrl || undefined,
          });
          pulledCount++;
        }
      }
    }

    if (data.source === 'supabase') {
      const localSynced = await db.bankTransfers.filter((t) => t.syncStatus === 'synced').toArray();
      for (const trf of localSynced) {
        if (!remoteUuids.has(trf.clientUuid)) {
          await db.bankTransfers.delete(trf.clientUuid);
          pulledCount++;
        }
      }
    }

    return pulledCount;
  } catch (err) {
    console.warn('Failed to pull bank transfers:', err);
    return 0;
  }
}

let isSyncingTransfersLock = false;

/**
 * Isolated bidirectional sync for bank accounts and bank-to-bank transfers.
 * Never reads or writes the `expenses` table.
 */
export async function syncBankTransfers(): Promise<{ syncedCount: number; failedCount: number; pulledCount: number }> {
  if (typeof window === 'undefined' || !navigator.onLine || isSyncingTransfersLock) {
    return { syncedCount: 0, failedCount: 0, pulledCount: 0 };
  }

  isSyncingTransfersLock = true;
  let syncedCount = 0;
  let failedCount = 0;
  let pulledCount = 0;

  try {
    // 1. Push pending bank accounts
    const pendingAccounts = await db.bankAccounts
      .filter((a) => a.syncStatus === 'pending' || a.syncStatus === 'failed')
      .toArray();

    for (const acc of pendingAccounts) {
      try {
        await db.bankAccounts.update(acc.clientUuid, { syncStatus: 'syncing' });
        const res = await fetch('/api/sync/bank-accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientUuid: acc.clientUuid,
            name: acc.name,
            bankName: acc.bankName,
            accountLast4: acc.accountLast4,
            upiId: acc.upiId,
            isActive: acc.isActive,
            createdByUserId: acc.createdByUserId,
          }),
        });
        if (!res.ok) throw new Error(`Bank account sync status ${res.status}`);
        const result = await res.json();
        if (!acc.isActive) {
          await db.bankAccounts.delete(acc.clientUuid);
        } else {
          const latest = await db.bankAccounts.get(acc.clientUuid);
          if (latest?.syncStatus === 'syncing') {
            await db.bankAccounts.update(acc.clientUuid, {
              id: result.id || acc.clientUuid,
              syncStatus: 'synced',
              syncError: undefined,
            });
          } else if (latest) {
            await db.bankAccounts.update(acc.clientUuid, {
              id: result.id || acc.clientUuid,
            });
          }
        }
        syncedCount++;
      } catch (err: any) {
        const latest = await db.bankAccounts.get(acc.clientUuid);
        if (latest?.syncStatus === 'syncing') {
          await db.bankAccounts.update(acc.clientUuid, {
            syncStatus: 'failed',
            syncError: err?.message || 'Sync error',
          });
        }
        failedCount++;
      }
    }

    // 2. Push pending bank transfers
    const pendingTransfers = await db.bankTransfers
      .filter((t) => t.syncStatus === 'pending' || t.syncStatus === 'failed')
      .sortBy('deviceCreatedAt');

    for (const trf of pendingTransfers) {
      try {
        await db.bankTransfers.update(trf.clientUuid, {
          syncStatus: 'syncing',
          lastSyncAttemptAt: new Date().toISOString(),
        });
        const res = await fetch('/api/sync/transfers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientUuid: trf.clientUuid,
            amountPaise: trf.amountPaise,
            currency: trf.currency,
            transferMode: trf.transferMode || 'bank_transfer',
            fromAccountId: trf.fromAccountId,
            fromAccountName: trf.fromAccountName,
            toAccountId: trf.toAccountId,
            toAccountName: trf.toAccountName,
            transferDate: trf.transferDate,
            transferTime: trf.transferTime,
            referenceNo: trf.referenceNo,
            notes: trf.notes,
            status: trf.status,
            recordedByUserId: trf.recordedByUserId,
            recordedByName: trf.recordedByName,
            deviceCreatedAt: trf.deviceCreatedAt,
            hasReceipt: trf.hasReceipt,
            receiptDataUrl: trf.receiptDataUrl,
          }),
        });
        if (!res.ok) throw new Error(`Transfer sync status ${res.status}`);
        const result = await res.json();
        if (trf.status === 'voided') {
          await db.bankTransfers.delete(trf.clientUuid);
          broadcastTransferDelete(trf.clientUuid);
        } else {
          // Only mark synced if the user did not make a newer edit while this upload was in flight
          const latest = await db.bankTransfers.get(trf.clientUuid);
          if (latest?.syncStatus === 'syncing') {
            await db.bankTransfers.update(trf.clientUuid, {
              id: result.id || trf.clientUuid,
              syncStatus: 'synced',
              serverCreatedAt: result.serverCreatedAt || new Date().toISOString(),
              syncError: undefined,
            });
          } else if (latest) {
            await db.bankTransfers.update(trf.clientUuid, {
              id: result.id || trf.clientUuid,
              serverCreatedAt: result.serverCreatedAt || latest.serverCreatedAt,
            });
          }
        }
        syncedCount++;
      } catch (err: any) {
        const latest = await db.bankTransfers.get(trf.clientUuid);
        if (latest?.syncStatus === 'syncing') {
          await db.bankTransfers.update(trf.clientUuid, {
            syncStatus: 'failed',
            syncError: err?.message || 'Sync error',
          });
        }
        failedCount++;
      }
    }

    // 3. Pull remote accounts & transfers
    const [accPulled, trfPulled] = await Promise.all([
      pullRemoteBankAccounts(),
      pullRemoteBankTransfers(),
    ]);
    pulledCount = accPulled + trfPulled;

    if (syncedCount > 0) {
      broadcastTransferChange();
    }
  } finally {
    isSyncingTransfersLock = false;
  }

  return { syncedCount, failedCount, pulledCount };
}

export async function applyRemoteTransferRealtimeEvent(
  table: 'bank_transfers' | 'bank_accounts',
  eventType: 'INSERT' | 'UPDATE' | 'DELETE',
  row: any
): Promise<void> {
  if (!row) return;
  const clientUuid = row.client_uuid || row.clientUuid;

  if (table === 'bank_accounts') {
    if (!clientUuid) return;
    if (eventType === 'DELETE' || row.is_active === false) {
      await db.bankAccounts.delete(clientUuid);
      return;
    }
    const existing = await db.bankAccounts.get(clientUuid);
    if (!existing) {
      await db.bankAccounts.put({
        id: row.id,
        clientUuid,
        name: row.name || '',
        bankName: row.bank_name || undefined,
        accountLast4: row.account_last4 || undefined,
        upiId: row.upi_id || undefined,
        isActive: true,
        createdByUserId: row.created_by_user_id || undefined,
        createdAt: row.created_at || new Date().toISOString(),
        updatedAt: row.updated_at || undefined,
        syncStatus: 'synced',
      });
    } else if (existing.syncStatus === 'synced') {
      await db.bankAccounts.update(clientUuid, {
        name: row.name || existing.name,
        bankName: row.bank_name || undefined,
        accountLast4: row.account_last4 || undefined,
        upiId: row.upi_id || undefined,
        updatedAt: row.updated_at || undefined,
      });
    }
    return;
  }

  if (!clientUuid) {
    if (row.id && (eventType === 'DELETE' || row.status === 'voided')) {
      const match = await db.bankTransfers.where('id').equals(row.id).first();
      if (match) await db.bankTransfers.delete(match.clientUuid);
    }
    return;
  }

  if (eventType === 'DELETE' || row.status === 'voided') {
    await db.bankTransfers.delete(clientUuid);
    return;
  }

  const existing = await db.bankTransfers.get(clientUuid);
  if (!existing) {
    await db.bankTransfers.put({
      id: row.id,
      clientUuid,
      amountPaise: Number(row.amount_paise ?? row.amountPaise),
      currency: row.currency || 'INR',
      transferMode: row.transfer_mode || 'bank_transfer',
      fromAccountId: row.from_account_id || undefined,
      fromAccountName: row.from_account_name || '',
      toAccountId: row.to_account_id || undefined,
      toAccountName: row.to_account_name || '',
      transferDate: row.transfer_date || getTodayIST(),
      transferTime: row.transfer_time || undefined,
      referenceNo: row.reference_no || undefined,
      notes: row.notes || undefined,
      status: row.status || 'active',
      recordedByUserId: row.recorded_by_user_id || '',
      recordedByName: row.recorded_by_name || 'Manu Shukla',
      deviceCreatedAt: row.device_created_at || row.created_at || new Date().toISOString(),
      serverCreatedAt: row.created_at || undefined,
      syncStatus: 'synced',
      hasReceipt: Boolean(row.has_receipt),
      receiptDataUrl: row.receipt_data_url || undefined,
    });
  } else if (existing.syncStatus === 'synced') {
    await db.bankTransfers.update(clientUuid, {
      amountPaise: Number(row.amount_paise ?? row.amountPaise) || existing.amountPaise,
      transferMode: row.transfer_mode || existing.transferMode || 'bank_transfer',
      fromAccountId: row.from_account_id || existing.fromAccountId,
      fromAccountName: row.from_account_name || existing.fromAccountName,
      toAccountId: row.to_account_id || existing.toAccountId,
      toAccountName: row.to_account_name || existing.toAccountName,
      transferDate: row.transfer_date || existing.transferDate,
      transferTime: row.transfer_time || existing.transferTime,
      referenceNo: row.reference_no || undefined,
      notes: row.notes || undefined,
      hasReceipt: row.has_receipt !== undefined ? Boolean(row.has_receipt) : existing.hasReceipt,
      receiptDataUrl: row.receipt_data_url || undefined,
    });
  }
}
