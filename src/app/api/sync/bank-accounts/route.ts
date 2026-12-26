import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '../../../../lib/supabase';

interface StoredBankAccount {
  id: string;
  clientUuid: string;
  name: string;
  bankName?: string;
  accountLast4?: string;
  upiId?: string;
  isActive: boolean;
  createdByUserId?: string;
  createdAt: string;
  updatedAt: string;
}

const localFallbackAccounts: Map<string, StoredBankAccount> = new Map();

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { clientUuid } = body;

    if (!clientUuid) {
      return NextResponse.json({ error: 'Missing clientUuid' }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();

    if (body.isActive === false) {
      if (supabase) {
        try {
          const { error: delError } = await supabase
            .from('bank_accounts')
            .delete()
            .eq('client_uuid', clientUuid);
          if (delError) console.warn('Supabase bank account delete error:', delError);
        } catch (err) {
          console.warn('Supabase bank account delete failed:', err);
        }
      }
      localFallbackAccounts.delete(clientUuid);
      return NextResponse.json({ clientUuid, status: 'deleted' });
    }

    const name = String(body.name || '').trim();
    if (!name) {
      return NextResponse.json({ error: 'Account name is required' }, { status: 400 });
    }

    const accountPayload = {
      client_uuid: clientUuid,
      name,
      bank_name: body.bankName ? String(body.bankName).trim() : null,
      account_last4: body.accountLast4 ? String(body.accountLast4).trim().slice(-4) : null,
      upi_id: body.upiId ? String(body.upiId).trim() : null,
      is_active: true,
      created_by_user_id: body.createdByUserId || null,
      updated_at: new Date().toISOString(),
    };

    if (supabase) {
      try {
        const { data: existing } = await supabase
          .from('bank_accounts')
          .select('*')
          .eq('client_uuid', clientUuid)
          .maybeSingle();

        if (existing) {
          const isIdentical =
            (existing.name || '') === name &&
            (existing.bank_name || '') === (accountPayload.bank_name || '') &&
            (existing.account_last4 || '') === (accountPayload.account_last4 || '') &&
            (existing.upi_id || '') === (accountPayload.upi_id || '') &&
            Boolean(existing.is_active) === true;

          if (isIdentical) {
            return NextResponse.json({
              id: existing.id,
              clientUuid: existing.client_uuid,
              createdAt: existing.created_at,
              status: 'synced',
            });
          }

          const { data: updated, error: updateError } = await supabase
            .from('bank_accounts')
            .update(accountPayload)
            .eq('client_uuid', clientUuid)
            .select()
            .single();

          if (updateError) {
            return NextResponse.json({ error: updateError.message }, { status: 500 });
          }

          return NextResponse.json({
            id: updated.id,
            clientUuid: updated.client_uuid,
            createdAt: updated.created_at,
            status: 'synced',
          });
        }

        const { data: inserted, error: insertError } = await supabase
          .from('bank_accounts')
          .insert(accountPayload)
          .select()
          .single();

        if (insertError) {
          return NextResponse.json({ error: insertError.message }, { status: 500 });
        }

        return NextResponse.json({
          id: inserted.id,
          clientUuid: inserted.client_uuid,
          createdAt: inserted.created_at,
          status: 'synced',
        });
      } catch (err: any) {
        return NextResponse.json({ error: err?.message || 'Database error' }, { status: 500 });
      }
    }

    const existing = localFallbackAccounts.get(clientUuid);
    const now = new Date().toISOString();
    const record: StoredBankAccount = {
      id: existing?.id || `acc-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      clientUuid,
      name,
      bankName: accountPayload.bank_name || undefined,
      accountLast4: accountPayload.account_last4 || undefined,
      upiId: accountPayload.upi_id || undefined,
      isActive: true,
      createdByUserId: body.createdByUserId,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    localFallbackAccounts.set(clientUuid, record);
    return NextResponse.json({
      id: record.id,
      clientUuid: record.clientUuid,
      createdAt: record.createdAt,
      status: 'synced',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Invalid request' }, { status: 500 });
  }
}

const ACCOUNT_LIST_COLUMNS =
  'id, client_uuid, name, bank_name, account_last4, upi_id, is_active, created_by_user_id, created_at, updated_at';

export async function GET(req?: NextRequest) {
  const searchParams = req?.url ? new URL(req.url).searchParams : new URLSearchParams();
  const sinceParam = searchParams.get('since');
  const validSince =
    sinceParam && !Number.isNaN(Date.parse(sinceParam)) ? new Date(sinceParam).toISOString() : null;

  const supabase = getSupabaseServerClient();

  if (supabase) {
    try {
      const serverTime = new Date().toISOString();

      if (validSince) {
        const [changedRes, uuidsRes] = await Promise.all([
          supabase
            .from('bank_accounts')
            .select(ACCOUNT_LIST_COLUMNS)
            .eq('is_active', true)
            .gt('updated_at', validSince)
            .order('name', { ascending: true }),
          supabase
            .from('bank_accounts')
            .select('client_uuid')
            .eq('is_active', true),
        ]);

        if (changedRes.error || uuidsRes.error) {
          const err = changedRes.error || uuidsRes.error;
          return NextResponse.json({ error: err?.message || 'Delta fetch error', records: [] }, { status: 500 });
        }

        return NextResponse.json({
          delta: true,
          serverTime,
          records: changedRes.data || [],
          activeUuids: (uuidsRes.data || []).map((r) => r.client_uuid).filter(Boolean),
          source: 'supabase',
        });
      }

      const { data: records, error } = await supabase
        .from('bank_accounts')
        .select(ACCOUNT_LIST_COLUMNS)
        .eq('is_active', true)
        .order('name', { ascending: true });

      if (error) {
        return NextResponse.json({ error: error.message, records: [] }, { status: 500 });
      }

      return NextResponse.json({
        delta: false,
        serverTime,
        records: records || [],
        activeUuids: (records || []).map((r) => r.client_uuid).filter(Boolean),
        source: 'supabase',
      });
    } catch (err: any) {
      return NextResponse.json({ error: err?.message || 'Database error', records: [] }, { status: 500 });
    }
  }

  const records = Array.from(localFallbackAccounts.values())
    .filter((a) => a.isActive)
    .sort((a, b) => a.name.localeCompare(b.name));

  return NextResponse.json({
    delta: false,
    serverTime: new Date().toISOString(),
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

    const supabase = getSupabaseServerClient();
    if (supabase) {
      try {
        const { error: delError } = await supabase
          .from('bank_accounts')
          .delete()
          .eq('client_uuid', clientUuid);
        if (delError) {
          return NextResponse.json({ error: delError.message }, { status: 500 });
        }
      } catch (err: any) {
        return NextResponse.json({ error: err?.message || 'Delete failed' }, { status: 500 });
      }
    }

    localFallbackAccounts.delete(clientUuid);
    return NextResponse.json({ clientUuid, status: 'deleted' });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Delete error' }, { status: 500 });
  }
}
