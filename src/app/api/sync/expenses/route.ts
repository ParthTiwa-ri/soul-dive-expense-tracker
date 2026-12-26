import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient, isSupabaseConfigured } from '../../../../lib/supabase';
import { getTodayIST } from '../../../../lib/constants';
import { fetchAllSupabasePages } from '../../../../lib/supabasePagination';

// In-memory fallback ledger for local development before Supabase keys are configured
interface StoredServerExpense {
  id: string;
  clientUuid: string;
  amountPaise: number;
  currency: string;
  description: string;
  categoryId: string;
  categoryName?: string;
  categoryNameHi?: string;
  vendorId?: string;
  vendorName?: string;
  phaseId: string;
  phaseName?: string;
  paymentMethod: string;
  paymentDate: string;
  paymentTime?: string;
  paidByUserId: string;
  paidByName: string;
  submittedByUserId: string;
  submittedByName: string;
  notes?: string;
  recordType: string;
  status: string;
  verificationStatus: string;
  verifiedByUserId?: string;
  verifiedByName?: string;
  verifiedAt?: string;
  deviceCreatedAt: string;
  serverCreatedAt: string;
  hasReceipt: boolean;
  receiptDataUrl?: string;
  updatedAt?: string;
}

const localFallbackLedger: Map<string, StoredServerExpense> = new Map();

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { clientUuid } = body;

    if (!clientUuid) {
      return NextResponse.json({ error: 'Missing clientUuid for idempotency' }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    // 1. Soft-delete tombstone: mark voided & clear heavy photo so deleted rows stay tiny (~400 bytes)
    //    and delta sync (?since=) delivers deletions without sending full activeUuids lists.
    if (body.status === 'voided') {
      const nowIso = new Date().toISOString();
      if (supabase) {
        try {
          const { error: delError } = await supabase
            .from('expenses')
            .update({
              status: 'voided',
              has_receipt: false,
              receipt_data_url: null,
              updated_at: nowIso,
            })
            .eq('client_uuid', clientUuid);
          if (delError) console.warn('Supabase soft-delete error:', delError);
        } catch (err) {
          console.warn('Supabase soft-delete failed:', err);
        }
      }
      const existingFallback = localFallbackLedger.get(clientUuid);
      if (existingFallback) {
        localFallbackLedger.set(clientUuid, {
          ...existingFallback,
          status: 'voided',
          hasReceipt: false,
          receiptDataUrl: undefined,
          updatedAt: nowIso,
        });
      }
      return NextResponse.json({ clientUuid, status: 'deleted', message: 'Expense deleted/voided' });
    }

    if (!body.amountPaise || body.amountPaise <= 0) {
      return NextResponse.json({ error: 'amountPaise must be greater than zero' }, { status: 400 });
    }

    const hasReceipt = Boolean(body.hasReceipt);
    const expensePayload: Record<string, any> = {
      client_uuid: clientUuid,
      amount_paise: body.amountPaise,
      currency: body.currency || 'INR',
      description: body.description || '',
      category_id: body.categoryId,
      category_name: body.categoryName,
      category_name_hi: body.categoryNameHi,
      vendor_id: body.vendorId,
      vendor_name: body.vendorName,
      phase_id: body.phaseId,
      phase_name: body.phaseName,
      payment_method: body.paymentMethod || 'cash',
      payment_date: body.paymentDate || getTodayIST(),
      payment_time: body.paymentTime,
      paid_by_user_id: body.paidByUserId,
      paid_by_name: body.paidByName,
      submitted_by_user_id: body.submittedByUserId,
      submitted_by_name: body.submittedByName,
      notes: body.notes,
      record_type: body.recordType || 'expense',
      status: body.status || 'active',
      verification_status: body.verificationStatus || 'pending',
      verified_by_user_id: body.verifiedByUserId,
      verified_by_name: body.verifiedByName,
      verified_at: body.verifiedAt,
      device_created_at: body.deviceCreatedAt,
      has_receipt: hasReceipt,
      updated_at: new Date().toISOString(),
    };

    // Never accidentally wipe an existing cloud receipt photo if a device edits metadata without the cached photo
    if (!hasReceipt) {
      expensePayload.receipt_data_url = null;
    } else if (body.receiptDataUrl !== undefined) {
      expensePayload.receipt_data_url = body.receiptDataUrl;
    }

    // 2. If Supabase is configured, write or update record in Supabase
    if (supabase) {
      try {
        const { data: existing } = await supabase
          .from('expenses')
          .select('*')
          .eq('client_uuid', clientUuid)
          .maybeSingle();

        if (existing) {
          // Check if literally anything changed (amount, description, category, payment method, date, vendor, notes, receipt, verification, payer)
          const receiptMatches =
            Boolean(existing.has_receipt) === hasReceipt &&
            (body.receiptDataUrl === undefined ||
              (existing.receipt_data_url || '') === (body.receiptDataUrl || ''));

          const isIdentical =
            Number(existing.amount_paise) === Number(body.amountPaise) &&
            (existing.description || '') === (body.description || '') &&
            (existing.verification_status || 'pending') === (body.verificationStatus || 'pending') &&
            (existing.status || 'active') === (body.status || 'active') &&
            (existing.payment_method || 'cash') === (body.paymentMethod || 'cash') &&
            (existing.payment_date || '') === (body.paymentDate || '') &&
            (existing.payment_time || '') === (body.paymentTime || '') &&
            (existing.category_id || '') === (body.categoryId || '') &&
            (existing.vendor_name || '') === (body.vendorName || '') &&
            (existing.paid_by_user_id || '') === (body.paidByUserId || '') &&
            (existing.submitted_by_user_id || '') === (body.submittedByUserId || '') &&
            (existing.notes || '') === (body.notes || '') &&
            receiptMatches;

          if (isIdentical) {
            return NextResponse.json({
              id: existing.id,
              clientUuid: existing.client_uuid,
              serverCreatedAt: existing.created_at,
              message: 'Idempotent hit: Record already synchronized',
            });
          }

          // Update existing record in Supabase
          const { data: updated, error: updateError } = await supabase
            .from('expenses')
            .update(expensePayload)
            .eq('client_uuid', clientUuid)
            .select('id, client_uuid, created_at, updated_at')
            .single();

          if (updateError) {
            console.error('Supabase update error:', updateError);
            return NextResponse.json(
              { error: updateError.message, details: updateError },
              { status: 500 }
            );
          }

          if (updated) {
            return NextResponse.json({
              id: updated.id,
              clientUuid: updated.client_uuid,
              serverCreatedAt: updated.created_at,
              updatedAt: updated.updated_at,
              status: 'synced',
              message: 'Record updated successfully in Supabase',
            });
          }
        } else {
          // Insert new record into Supabase
          const { data: inserted, error: insertError } = await supabase
            .from('expenses')
            .insert(expensePayload)
            .select('id, client_uuid, created_at')
            .single();

          if (insertError) {
            console.error('Supabase insert error:', insertError);
            return NextResponse.json(
              { error: insertError.message, details: insertError },
              { status: 500 }
            );
          }

          if (inserted) {
            return NextResponse.json({
              id: inserted.id,
              clientUuid: inserted.client_uuid,
              serverCreatedAt: inserted.created_at,
              status: 'synced',
            });
          }
        }
      } catch (dbErr: any) {
        console.error('Supabase request failed:', dbErr);
        return NextResponse.json(
          { error: dbErr?.message || 'Database error' },
          { status: 500 }
        );
      }
    }

    // 3. Local In-Memory Fallback (when Supabase is not yet configured or offline)
    if (localFallbackLedger.has(clientUuid)) {
      const existing = localFallbackLedger.get(clientUuid)!;
      const isIdentical =
        existing.amountPaise === body.amountPaise &&
        (existing.description || '') === (body.description || '') &&
        (existing.verificationStatus || 'pending') === (body.verificationStatus || 'pending') &&
        (existing.status || 'active') === (body.status || 'active') &&
        (existing.paymentMethod || 'cash') === (body.paymentMethod || 'cash') &&
        (existing.paymentDate || '') === (body.paymentDate || '') &&
        (existing.paymentTime || '') === (body.paymentTime || '') &&
        (existing.categoryId || '') === (body.categoryId || '') &&
        (existing.vendorName || '') === (body.vendorName || '') &&
        (existing.paidByUserId || '') === (body.paidByUserId || '') &&
        (existing.notes || '') === (body.notes || '') &&
        Boolean(existing.hasReceipt) === Boolean(body.hasReceipt) &&
        (existing.receiptDataUrl || '') === (body.receiptDataUrl || '');

      if (isIdentical) {
        return NextResponse.json({
          id: existing.id,
          clientUuid: existing.clientUuid,
          serverCreatedAt: existing.serverCreatedAt,
          message: 'Idempotent hit: Record already synchronized',
        });
      }

      // Update existing record in fallback ledger
      const updatedRecord: StoredServerExpense = {
        ...existing,
        amountPaise: body.amountPaise,
        description: body.description || '',
        categoryId: body.categoryId,
        categoryName: body.categoryName,
        categoryNameHi: body.categoryNameHi,
        vendorId: body.vendorId,
        vendorName: body.vendorName,
        phaseId: body.phaseId,
        phaseName: body.phaseName,
        paymentMethod: body.paymentMethod || 'cash',
        paymentDate: body.paymentDate || existing.paymentDate,
        paymentTime: body.paymentTime,
        paidByUserId: body.paidByUserId || existing.paidByUserId,
        paidByName: body.paidByName || existing.paidByName,
        submittedByUserId: body.submittedByUserId || existing.submittedByUserId,
        submittedByName: body.submittedByName || existing.submittedByName,
        notes: body.notes,
        status: body.status || 'active',
        verificationStatus: body.verificationStatus || existing.verificationStatus,
        verifiedByUserId: body.verifiedByUserId || existing.verifiedByUserId,
        verifiedByName: body.verifiedByName || existing.verifiedByName,
        verifiedAt: body.verifiedAt || existing.verifiedAt,
        hasReceipt: hasReceipt,
        receiptDataUrl: !hasReceipt
          ? undefined
          : body.receiptDataUrl !== undefined
          ? body.receiptDataUrl
          : existing.receiptDataUrl,
        updatedAt: new Date().toISOString(),
      };
      localFallbackLedger.set(clientUuid, updatedRecord);

      return NextResponse.json({
        id: existing.id,
        clientUuid: existing.clientUuid,
        serverCreatedAt: existing.serverCreatedAt,
        status: 'synced',
        message: 'Record updated in fallback ledger',
      });
    }

    const serverId = `srv-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const serverCreatedAt = new Date().toISOString();

    const newExpense: StoredServerExpense = {
      id: serverId,
      clientUuid,
      amountPaise: body.amountPaise,
      currency: body.currency || 'INR',
      description: body.description || '',
      categoryId: body.categoryId,
      categoryName: body.categoryName,
      categoryNameHi: body.categoryNameHi,
      vendorId: body.vendorId,
      vendorName: body.vendorName,
      phaseId: body.phaseId,
      phaseName: body.phaseName,
      paymentMethod: body.paymentMethod || 'cash',
      paymentDate: body.paymentDate || getTodayIST(),
      paymentTime: body.paymentTime,
      paidByUserId: body.paidByUserId,
      paidByName: body.paidByName,
      submittedByUserId: body.submittedByUserId,
      submittedByName: body.submittedByName,
      notes: body.notes,
      recordType: body.recordType || 'expense',
      status: body.status || 'active',
      verificationStatus: body.verificationStatus || 'pending',
      verifiedByUserId: body.verifiedByUserId,
      verifiedByName: body.verifiedByName,
      verifiedAt: body.verifiedAt,
      deviceCreatedAt: body.deviceCreatedAt,
      serverCreatedAt,
      hasReceipt: Boolean(body.hasReceipt),
      receiptDataUrl: body.receiptDataUrl,
      updatedAt: serverCreatedAt,
    };

    localFallbackLedger.set(clientUuid, newExpense);

    return NextResponse.json({
      id: serverId,
      clientUuid,
      serverCreatedAt,
      status: 'synced',
    });
  } catch (err: any) {
    console.error('Error in /api/sync/expenses:', err);
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}

const EXPENSE_LIST_COLUMNS =
  'id, client_uuid, amount_paise, currency, description, category_id, category_name, category_name_hi, vendor_id, vendor_name, phase_id, phase_name, payment_method, payment_date, payment_time, paid_by_user_id, paid_by_name, submitted_by_user_id, submitted_by_name, notes, record_type, status, verification_status, verified_by_user_id, verified_by_name, verified_at, device_created_at, has_receipt, created_at, updated_at';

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
      // 1. On-demand single receipt photo fetch (downloaded once per device and cached in IndexedDB)
      if (receiptFor) {
        const { data: row, error } = await supabase
          .from('expenses')
          .select('client_uuid, receipt_data_url')
          .eq('client_uuid', receiptFor)
          .maybeSingle();

        if (error) {
          return NextResponse.json({ error: error.message }, { status: 500 });
        }

        return NextResponse.json(
          {
            clientUuid: receiptFor,
            receiptDataUrl: row?.receipt_data_url || null,
          },
          { headers: { 'Cache-Control': 'private, max-age=86400' } }
        );
      }

      const serverTime = new Date().toISOString();

      // 2. Delta sync mode:
      //    - New clients pass `?tombstones=1`: receive changed rows + soft-delete tombstones, NO `activeUuids` (O(changed rows)).
      //    - Legacy clients omitting `tombstones=1` (e.g. df63e44): still receive `activeUuids` so they never wipe local IndexedDB.
      if (validSince) {
        if (useTombstones) {
          const changedRes = await fetchAllSupabasePages((from, to) =>
            supabase
              .from('expenses')
              .select(EXPENSE_LIST_COLUMNS)
              .gt('updated_at', validSince)
              .order('updated_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          );

          if (changedRes.error) {
            console.error('Supabase delta fetch error in GET /api/sync/expenses:', changedRes.error);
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
              .from('expenses')
              .select(EXPENSE_LIST_COLUMNS)
              .neq('status', 'voided')
              .gt('updated_at', validSince)
              .order('updated_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          ),
          fetchAllSupabasePages<{ client_uuid: string }>((from, to) =>
            supabase
              .from('expenses')
              .select('client_uuid')
              .neq('status', 'voided')
              .order('id', { ascending: true })
              .range(from, to)
          ),
        ]);

        if (changedRes.error || uuidsRes.error) {
          const err = changedRes.error || uuidsRes.error;
          console.error('Supabase legacy delta fetch error in GET /api/sync/expenses:', err);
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

      // 3. Full lightweight pull (NO base64 receipt_data_url blobs, paginated in 1,000-row chunks)
      const fullRes = await fetchAllSupabasePages((from, to) =>
        supabase
          .from('expenses')
          .select(EXPENSE_LIST_COLUMNS)
          .neq('status', 'voided')
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      );

      if (fullRes.error) {
        console.error('Supabase fetch error in GET /api/sync/expenses:', fullRes.error);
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
      console.error('Failed to fetch from Supabase:', err);
      return NextResponse.json(
        { error: err?.message || 'Database fetch error', totalCount: 0, records: [] },
        { status: 500 }
      );
    }
  }

  // Fallback to local memory ledger (supports delta tombstones and full active pulls)
  if (receiptFor) {
    const match = localFallbackLedger.get(receiptFor);
    return NextResponse.json({
      clientUuid: receiptFor,
      receiptDataUrl: match?.receiptDataUrl || null,
    });
  }

  if (validSince) {
    const sinceMs = Date.parse(validSince);
    if (useTombstones) {
      const records = Array.from(localFallbackLedger.values())
        .filter((e) => Date.parse(e.updatedAt || e.serverCreatedAt) > sinceMs)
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

    const active = Array.from(localFallbackLedger.values()).filter((e) => e.status !== 'voided');
    const records = active
      .filter((e) => Date.parse(e.updatedAt || e.serverCreatedAt) > sinceMs)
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

  const records = Array.from(localFallbackLedger.values())
    .filter((e) => e.status !== 'voided')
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
          .from('expenses')
          .update({
            status: 'voided',
            has_receipt: false,
            receipt_data_url: null,
            updated_at: nowIso,
          })
          .eq('client_uuid', clientUuid);
        if (delError) {
          console.error('Supabase soft-delete error:', delError);
          return NextResponse.json({ error: delError.message }, { status: 500 });
        }
      } catch (err: any) {
        console.error('Supabase soft-delete failed:', err);
        return NextResponse.json({ error: err.message }, { status: 500 });
      }
    }

    const existingFallback = localFallbackLedger.get(clientUuid);
    if (existingFallback) {
      localFallbackLedger.set(clientUuid, {
        ...existingFallback,
        status: 'voided',
        hasReceipt: false,
        receiptDataUrl: undefined,
        updatedAt: nowIso,
      });
    }

    return NextResponse.json({
      success: true,
      clientUuid,
      message: 'Expense deleted successfully from server ledger',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Server error' }, { status: 500 });
  }
}
