import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '../../../../lib/supabase';
import { getTodayIST } from '../../../../lib/constants';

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

    // 1. Handle deletion / voiding
    if (body.status === 'voided') {
      if (supabase) {
        try {
          const { error: delError } = await supabase
            .from('bank_transfers')
            .delete()
            .eq('client_uuid', clientUuid);
          if (delError) console.warn('Supabase transfer delete error:', delError);
        } catch (err) {
          console.warn('Supabase transfer delete failed:', err);
        }
      }
      localFallbackTransfers.delete(clientUuid);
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

    const transferPayload = {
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
      has_receipt: Boolean(body.hasReceipt),
      receipt_data_url: body.receiptDataUrl || null,
      updated_at: new Date().toISOString(),
    };

    if (supabase) {
      try {
        const { data: existing } = await supabase
          .from('bank_transfers')
          .select('*')
          .eq('client_uuid', clientUuid)
          .maybeSingle();

        if (existing) {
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
            Boolean(existing.has_receipt) === Boolean(body.hasReceipt) &&
            (existing.receipt_data_url || '') === (body.receiptDataUrl || '');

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

export async function GET() {
  const supabase = getSupabaseServerClient();

  if (supabase) {
    try {
      const { data: records, error } = await supabase
        .from('bank_transfers')
        .select('*')
        .neq('status', 'voided')
        .order('transfer_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(5000);

      if (error) {
        console.error('Supabase fetch error in GET /api/sync/transfers:', error);
        return NextResponse.json(
          { error: error.message, totalCount: 0, records: [] },
          { status: 500 }
        );
      }

      return NextResponse.json({
        totalCount: records?.length || 0,
        records: records || [],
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

  const records = Array.from(localFallbackTransfers.values())
    .filter((t) => t.status !== 'voided')
    .sort((a, b) => new Date(b.serverCreatedAt).getTime() - new Date(a.serverCreatedAt).getTime());

  return NextResponse.json({
    totalCount: records.length,
    records,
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

    const supabase = getSupabaseServerClient();
    if (supabase) {
      try {
        const { error: delError } = await supabase
          .from('bank_transfers')
          .delete()
          .eq('client_uuid', clientUuid);
        if (delError) {
          console.error('Supabase transfer delete error:', delError);
          return NextResponse.json({ error: delError.message }, { status: 500 });
        }
      } catch (err: any) {
        console.error('Supabase transfer delete failed:', err);
        return NextResponse.json({ error: err?.message || 'Delete failed' }, { status: 500 });
      }
    }

    localFallbackTransfers.delete(clientUuid);
    return NextResponse.json({ clientUuid, status: 'deleted' });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Delete error' }, { status: 500 });
  }
}
