import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '../../../../lib/supabase';
import { getTodayIST } from '../../../../lib/constants';
import { fetchAllSupabasePages } from '../../../../lib/supabasePagination';

interface StoredBankTransfer {
  id: string;
  clientUuid: string;
  amountPaise: number;
  currency: string;
  transferMode: string;
  fromAccountId?: string;
  fromAccountName: string;
  toAccountId?: string;
  toAccountName: string;
  transferDate: string;
  transferTime?: string;
  referenceNo?: string;
  notes?: string;
  status: string;
  recordedByUserId?: string;
  recordedByName?: string;
  deviceCreatedAt: string;
  serverCreatedAt: string;
  hasReceipt: boolean;
  receiptDataUrl?: string;
  updatedAt?: string;
}

// Separate in-memory fallback map (never shares state with expenses)
const localFallbackTransfers: Map<string, StoredBankTransfer> = new Map();

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { clientUuid } = body;

    if (!clientUuid) {
      return NextResponse.json({ error: 'Missing clientUuid for idempotency' }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 1. Soft-delete tombstone: mark voided & clear heavy screenshot so delta sync stays O(changed rows)
    if (body.status === 'voided') {
      const nowIso = new Date().toISOString();
      if (supabase) {
        try {
          const { error: delError } = await supabase
            .from('bank_transfers')
            .update({
              status: 'voided',
              has_receipt: false,
              receipt_data_url: null,
              updated_at: nowIso,
            })
            .eq('client_uuid', clientUuid);
          if (delError) console.warn('Supabase transfer soft-delete error:', delError);
        } catch (err) {
          console.warn('Supabase transfer soft-delete failed:', err);
        }
      }
      const existingFallback = localFallbackTransfers.get(clientUuid);
      if (existingFallback) {
        localFallbackTransfers.set(clientUuid, {
          ...existingFallback,
          status: 'voided',
          hasReceipt: false,
          receiptDataUrl: undefined,
          updatedAt: nowIso,
        });
      }
      return NextResponse.json({ clientUuid, status: 'deleted', message: 'Transfer deleted' });
    }

    const amountPaise = Math.round(Number(body.amountPaise));
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      return NextResponse.json({ error: 'Invalid transfer amountPaise' }, { status: 400 });
    }

    const fromAccountName = String(body.fromAccountName || '').trim();
    const toAccountName = String(body.toAccountName || '').trim();
    if (!fromAccountName || !toAccountName) {
      return NextResponse.json({ error: 'Both fromAccountName and toAccountName are required' }, { status: 400 });
    }

    const transferMode =
      body.transferMode === 'upi' || body.transferMode === 'cheque'
        ? body.transferMode
        : 'bank_transfer';

    const hasReceipt = Boolean(body.hasReceipt);
    const transferPayload: Record<string, any> = {
      client_uuid: clientUuid,
      amount_paise: amountPaise,
      currency: body.currency || 'INR',
      transfer_mode: transferMode,
      from_account_id: body.fromAccountId || null,
      from_account_name: fromAccountName,
      to_account_id: body.toAccountId || null,
      to_account_name: toAccountName,
      transfer_date: body.transferDate || getTodayIST(),
      transfer_time: body.transferTime || null,
      reference_no: body.referenceNo || null,
      notes: body.notes || null,
      status: body.status || 'active',
      recorded_by_user_id: body.recordedByUserId || null,
      recorded_by_name: body.recordedByName || null,
      device_created_at: body.deviceCreatedAt || new Date().toISOString(),
      has_receipt: hasReceipt,
      updated_at: new Date().toISOString(),
    };

    if (!hasReceipt) {
      transferPayload.receipt_data_url = null;
    } else if (body.receiptDataUrl !== undefined) {
      transferPayload.receipt_data_url = body.receiptDataUrl;
    }

    if (supabase) {
      try {
        const { data: existing } = await supabase
          .from('bank_transfers')
          .select('*')
          .eq('client_uuid', clientUuid)
          .maybeSingle();

        if (existing) {
          const receiptMatches =
            Boolean(existing.has_receipt) === hasReceipt &&
            (body.receiptDataUrl === undefined ||
              (existing.receipt_data_url || '') === (body.receiptDataUrl || ''));

          const isIdentical =
            Number(existing.amount_paise) === amountPaise &&
            (existing.transfer_mode || 'bank_transfer') === transferMode &&
            (existing.from_account_name || '') === fromAccountName &&
            (existing.to_account_name || '') === toAccountName &&
            (existing.transfer_date || '') === (body.transferDate || '') &&
            (existing.transfer_time || '') === (body.transferTime || '') &&
            (existing.reference_no || '') === (body.referenceNo || '') &&
            (existing.notes || '') === (body.notes || '') &&
            (existing.status || 'active') === (body.status || 'active') &&
            receiptMatches;

          if (isIdentical) {
            return NextResponse.json({
              id: existing.id,
              clientUuid: existing.client_uuid,
              serverCreatedAt: existing.created_at,
              message: 'Idempotent hit: Transfer already synchronized',
            });
          }

          const { data: updated, error: updateError } = await supabase
            .from('bank_transfers')
            .update(transferPayload)
            .eq('client_uuid', clientUuid)
            .select()
            .single();

          if (updateError) {
            console.error('Supabase transfer update error:', updateError);
            return NextResponse.json({ error: updateError.message }, { status: 500 });
          }

          return NextResponse.json({
            id: updated.id,
            clientUuid: updated.client_uuid,
            serverCreatedAt: updated.created_at,
            status: 'synced',
          });
        }

        const { data: inserted, error: insertError } = await supabase
          .from('bank_transfers')
          .insert(transferPayload)
          .select()
          .single();

        if (insertError) {
          console.error('Supabase transfer insert error:', insertError);
          return NextResponse.json({ error: insertError.message }, { status: 500 });
        }

        return NextResponse.json({
          id: inserted.id,
          clientUuid: inserted.client_uuid,
          serverCreatedAt: inserted.created_at,
          status: 'synced',
        });
      } catch (err: any) {
        console.error('Failed to sync transfer to Supabase:', err);
        return NextResponse.json({ error: err?.message || 'Database sync error' }, { status: 500 });
      }
    }

    // In-memory fallback
    const existing = localFallbackTransfers.get(clientUuid);
    const serverCreatedAt = existing?.serverCreatedAt || new Date().toISOString();
    const record: StoredBankTransfer = {
      id: existing?.id || `trf-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      clientUuid,
      amountPaise,
      currency: body.currency || 'INR',
      transferMode,
      fromAccountId: body.fromAccountId,
      fromAccountName,
      toAccountId: body.toAccountId,
      toAccountName,
      transferDate: body.transferDate || getTodayIST(),
      transferTime: body.transferTime,
      referenceNo: body.referenceNo,
      notes: body.notes,
      status: body.status || 'active',
      recordedByUserId: body.recordedByUserId,
      recordedByName: body.recordedByName,
      deviceCreatedAt: body.deviceCreatedAt || new Date().toISOString(),
      serverCreatedAt,
      hasReceipt: Boolean(body.hasReceipt),
      receiptDataUrl: body.receiptDataUrl,
      updatedAt: new Date().toISOString(),
    };

    localFallbackTransfers.set(clientUuid, record);
    return NextResponse.json({
      id: record.id,
      clientUuid: record.clientUuid,
      serverCreatedAt,
      status: 'synced',
    });
  } catch (err: any) {
    console.error('POST /api/sync/transfers error:', err);
    return NextResponse.json({ error: err?.message || 'Invalid request' }, { status: 500 });
  }
}

const TRANSFER_LIST_COLUMNS =
  'id, client_uuid, amount_paise, currency, transfer_mode, from_account_id, from_account_name, to_account_id, to_account_name, transfer_date, transfer_time, reference_no, notes, status, recorded_by_user_id, recorded_by_name, device_created_at, has_receipt, created_at, updated_at';

export async function GET(req?: NextRequest) {
  const searchParams = req?.url ? new URL(req.url).searchParams : new URLSearchParams();
  const receiptFor = searchParams.get('receiptFor');
  const sinceParam = searchParams.get('since');
  const useTombstones = searchParams.get('tombstones') === '1';
  const validSince =
    sinceParam && !Number.isNaN(Date.parse(sinceParam)) ? new Date(sinceParam).toISOString() : null;

  const supabase = getSupabaseServerClient();

  if (supabase) {
    try {
      if (receiptFor) {
        const { data: row, error } = await supabase
          .from('bank_transfers')
          .select('client_uuid, receipt_data_url')
          .eq('client_uuid', receiptFor)
          .maybeSingle();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json(
          { clientUuid: receiptFor, receiptDataUrl: row?.receipt_data_url || null },
          { headers: { 'Cache-Control': 'private, max-age=86400' } }
        );
      }

      const serverTime = new Date().toISOString();

      // Delta sync: opt-in `?tombstones=1` omits `activeUuids`; legacy clients still receive `activeUuids`
      if (validSince) {
        if (useTombstones) {
          const changedRes = await fetchAllSupabasePages((from, to) =>
            supabase
              .from('bank_transfers')
              .select(TRANSFER_LIST_COLUMNS)
              .gt('updated_at', validSince)
              .order('updated_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          );

          if (changedRes.error) {
            return NextResponse.json(
              { error: changedRes.error?.message || 'Delta fetch error', totalCount: 0, records: [], truncated: true },
              { status: 500 }
            );
          }

          return NextResponse.json({
            delta: true,
            tombstones: true,
            truncated: changedRes.truncated,
            serverTime,
            totalCount: changedRes.rows.length,
            records: changedRes.rows,
            source: 'supabase',
          });
        }

        const [changedRes, uuidsRes] = await Promise.all([
          fetchAllSupabasePages((from, to) =>
            supabase
              .from('bank_transfers')
              .select(TRANSFER_LIST_COLUMNS)
              .neq('status', 'voided')
              .gt('updated_at', validSince)
              .order('updated_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          ),
          fetchAllSupabasePages<{ client_uuid: string }>((from, to) =>
            supabase
              .from('bank_transfers')
              .select('client_uuid')
              .neq('status', 'voided')
              .order('id', { ascending: true })
              .range(from, to)
          ),
        ]);

        if (changedRes.error || uuidsRes.error) {
          const err = changedRes.error || uuidsRes.error;
          return NextResponse.json(
            { error: err?.message || 'Delta fetch error', totalCount: 0, records: [], truncated: true },
            { status: 500 }
          );
        }

        return NextResponse.json({
          delta: true,
          tombstones: false,
          truncated: changedRes.truncated || uuidsRes.truncated,
          serverTime,
          totalCount: changedRes.rows.length,
          records: changedRes.rows,
          activeUuids: uuidsRes.rows.map((r) => r.client_uuid).filter(Boolean),
          source: 'supabase',
        });
      }

      const fullRes = await fetchAllSupabasePages((from, to) =>
        supabase
          .from('bank_transfers')
          .select(TRANSFER_LIST_COLUMNS)
          .neq('status', 'voided')
          .order('transfer_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      );

      if (fullRes.error) {
        console.error('Supabase fetch error in GET /api/sync/transfers:', fullRes.error);
        return NextResponse.json(
          { error: fullRes.error.message, totalCount: 0, records: [], truncated: true },
          { status: 500 }
        );
      }

      return NextResponse.json({
        delta: false,
        truncated: fullRes.truncated,
        serverTime,
        totalCount: fullRes.rows.length,
        records: fullRes.rows,
        activeUuids: fullRes.rows.map((r: any) => r.client_uuid).filter(Boolean),
        source: 'supabase',
      });
    } catch (err: any) {
      console.error('Failed to fetch bank transfers from Supabase:', err);
      return NextResponse.json(
        { error: err?.message || 'Database fetch error', totalCount: 0, records: [] },
        { status: 500 }
      );
    }
  }

  if (receiptFor) {
    const match = localFallbackTransfers.get(receiptFor);
    return NextResponse.json({ clientUuid: receiptFor, receiptDataUrl: match?.receiptDataUrl || null });
  }

  if (validSince) {
    const sinceMs = Date.parse(validSince);
    if (useTombstones) {
      const records = Array.from(localFallbackTransfers.values())
        .filter((t) => Date.parse(t.updatedAt || t.serverCreatedAt) > sinceMs)
        .sort((a, b) => Date.parse(b.updatedAt || b.serverCreatedAt) - Date.parse(a.updatedAt || a.serverCreatedAt))
        .map(({ receiptDataUrl: _omit, ...rest }) => rest);

      return NextResponse.json({
        delta: true,
        tombstones: true,
        truncated: false,
        serverTime: new Date().toISOString(),
        totalCount: records.length,
        records,
        source: 'local_memory',
      });
    }

    const active = Array.from(localFallbackTransfers.values()).filter((t) => t.status !== 'voided');
    const records = active
      .filter((t) => Date.parse(t.updatedAt || t.serverCreatedAt) > sinceMs)
      .sort((a, b) => Date.parse(b.updatedAt || b.serverCreatedAt) - Date.parse(a.updatedAt || a.serverCreatedAt))
      .map(({ receiptDataUrl: _omit, ...rest }) => rest);

    return NextResponse.json({
      delta: true,
      tombstones: false,
      truncated: false,
      serverTime: new Date().toISOString(),
      totalCount: records.length,
      records,
      activeUuids: active.map((r) => r.clientUuid),
      source: 'local_memory',
    });
  }

  const records = Array.from(localFallbackTransfers.values())
    .filter((t) => t.status !== 'voided')
    .sort((a, b) => new Date(b.serverCreatedAt).getTime() - new Date(a.serverCreatedAt).getTime())
    .map(({ receiptDataUrl: _omit, ...rest }) => rest);

  return NextResponse.json({
    delta: false,
    truncated: false,
    serverTime: new Date().toISOString(),
    totalCount: records.length,
    records,
    activeUuids: records.map((r) => r.clientUuid),
    source: 'local_memory',
  });
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let clientUuid = searchParams.get('clientUuid');
    if (!clientUuid) {
      try {
        const body = await req.json();
        clientUuid = body.clientUuid;
      } catch {}
    }

    if (!clientUuid) {
      return NextResponse.json({ error: 'Missing clientUuid' }, { status: 400 });
    }

    const nowIso = new Date().toISOString();
    const supabase = getSupabaseServerClient();
    if (supabase) {
      try {
        const { error: delError } = await supabase
          .from('bank_transfers')
          .update({
            status: 'voided',
            has_receipt: false,
            receipt_data_url: null,
            updated_at: nowIso,
          })
          .eq('client_uuid', clientUuid);
        if (delError) {
          console.error('Supabase transfer soft-delete error:', delError);
          return NextResponse.json({ error: delError.message }, { status: 500 });
        }
      } catch (err: any) {
        console.error('Supabase transfer soft-delete failed:', err);
        return NextResponse.json({ error: err?.message || 'Delete failed' }, { status: 500 });
      }
    }

    const existingFallback = localFallbackTransfers.get(clientUuid);
    if (existingFallback) {
      localFallbackTransfers.set(clientUuid, {
        ...existingFallback,
        status: 'voided',
        hasReceipt: false,
        receiptDataUrl: undefined,
        updatedAt: nowIso,
      });
    }
    return NextResponse.json({ clientUuid, status: 'deleted' });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Delete error' }, { status: 500 });
  }
}
