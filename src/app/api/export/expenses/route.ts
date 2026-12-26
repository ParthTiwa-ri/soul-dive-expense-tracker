import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '../../../../lib/supabase';
import { getTodayIST } from '../../../../lib/constants';
import { fetchAllSupabasePages } from '../../../../lib/supabasePagination';

const EXPORT_COLUMNS =
  'id, payment_date, description, vendor_name, category_id, category_name, category_name_hi, amount_paise, payment_method, paid_by_user_id, paid_by_name, submitted_by_user_id, submitted_by_name, has_receipt';

function formatExportDate(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const [y, m, d] = parts;
    const yy = y.length === 4 ? y.slice(2) : y;
    return `${d}/${m}/${yy}`;
  }
  return dateStr;
}

function escapeCsv(val: string): string {
  return `"${String(val || '').replace(/"/g, '""')}"`;
}

export async function GET(req: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get('q') || '').trim().toLowerCase();
    const submitter = searchParams.get('submitter') || 'all';
    const startDate = searchParams.get('startDate') || '';
    const endDate = searchParams.get('endDate') || '';
    const method = searchParams.get('method') || 'all';
    const category = searchParams.get('category') || 'all';
    const onlyReceipts = searchParams.get('onlyReceipts') === '1';
    const sortBy = searchParams.get('sortBy') || 'date-desc';

    const { rows, error } = await fetchAllSupabasePages((from, to) => {
      let query = supabase
        .from('expenses')
        .select(EXPORT_COLUMNS)
        .neq('status', 'voided');

      if (startDate) query = query.gte('payment_date', startDate);
      if (endDate) query = query.lte('payment_date', endDate);
      if (method !== 'all') query = query.eq('payment_method', method);
      if (category !== 'all') query = query.eq('category_id', category);
      if (onlyReceipts) query = query.eq('has_receipt', true);

      if (sortBy === 'date-asc') {
        query = query.order('payment_date', { ascending: true }).order('id', { ascending: true });
      } else if (sortBy === 'amount-desc') {
        query = query.order('amount_paise', { ascending: false }).order('id', { ascending: false });
      } else if (sortBy === 'amount-asc') {
        query = query.order('amount_paise', { ascending: true }).order('id', { ascending: true });
      } else {
        query = query.order('payment_date', { ascending: false }).order('id', { ascending: false });
      }

      return query.range(from, to);
    });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const filtered = rows.filter((r: any) => {
      if (submitter === 'krishna') {
        const isKrishna =
          r.submitted_by_user_id === '11111111-1111-1111-1111-111111111111' ||
          r.paid_by_user_id === '11111111-1111-1111-1111-111111111111' ||
          /कृष्ण|krishna|murari|tiwari/i.test(r.submitted_by_name || '') ||
          /कृष्ण|krishna|murari|tiwari/i.test(r.paid_by_name || '');
        if (!isKrishna) return false;
      } else if (submitter === 'manu') {
        const isManu =
          r.submitted_by_user_id === '22222222-2222-2222-2222-222222222222' ||
          r.paid_by_user_id === '22222222-2222-2222-2222-222222222222' ||
          /manu|shukla/i.test(r.submitted_by_name || '') ||
          /manu|shukla/i.test(r.paid_by_name || '');
        if (!isManu) return false;
      }

      if (q) {
        const hay = [
          r.description || '',
          r.vendor_name || '',
          r.paid_by_name || '',
          r.submitted_by_name || '',
          r.category_name_hi || '',
          r.category_name || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const headers = [
      'Date',
      'Description',
      'Vendor',
      'Amount (INR)',
      'Payment Method',
      'Submitted By',
      'Has Receipt',
    ];

    const lines = [headers.join(',')];
    for (const r of filtered) {
      lines.push(
        [
          formatExportDate(r.payment_date),
          escapeCsv(r.description || ''),
          escapeCsv(r.vendor_name || ''),
          (Number(r.amount_paise || 0) / 100).toFixed(2),
          r.payment_method || 'cash',
          escapeCsv(r.submitted_by_name || r.paid_by_name || ''),
          r.has_receipt ? 'Yes' : 'No',
        ].join(',')
      );
    }

    const csv = '\uFEFF' + lines.join('\n');
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="SoulDive_Expenses_${getTodayIST()}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('GET /api/export/expenses failed:', err);
    return NextResponse.json({ error: err?.message || 'Export error' }, { status: 500 });
  }
}
