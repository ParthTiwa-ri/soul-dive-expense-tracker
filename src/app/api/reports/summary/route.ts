import { NextResponse } from 'next/server';
import { getSupabaseServerClient } from '../../../../lib/supabase';
import { getTodayIST } from '../../../../lib/constants';
import { fetchAllSupabasePages } from '../../../../lib/supabasePagination';

const SUMMARY_COLUMNS =
  'id, amount_paise, payment_date, payment_method, category_name, category_name_hi, has_receipt';

export async function GET() {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ source: 'unavailable' }, { status: 503 });
  }

  try {
    const { rows, truncated, error } = await fetchAllSupabasePages((from, to) =>
      supabase
        .from('expenses')
        .select(SUMMARY_COLUMNS)
        .neq('status', 'voided')
        .order('id', { ascending: true })
        .range(from, to)
    );

    if (error) {
      console.error('Supabase error in GET /api/reports/summary:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const todayStr = getTodayIST();
    const currentMonthStr = todayStr.substring(0, 7);

    // Track last 35 days + current month daily buckets so 7d/14d/30d/this_month render server-side
    const dailyMap: Record<string, { totalPaise: number; count: number }> = {};
    const categoryMapHi: Record<string, number> = {};
    const categoryMapEn: Record<string, number> = {};
    const methodMap: Record<string, number> = {};

    let totalOutflowPaise = 0;
    let thisMonthOutflowPaise = 0;
    let todayOutflowPaise = 0;
    let receiptCount = 0;

    for (const r of rows) {
      const amountPaise = Number(r.amount_paise) || 0;
      const paymentDate = String(r.payment_date || '');
      const method = String(r.payment_method || 'cash').toUpperCase();
      const catHi = r.category_name_hi || r.category_name || 'अन्य';
      const catEn = r.category_name || 'Other';

      totalOutflowPaise += amountPaise;
      if (paymentDate.startsWith(currentMonthStr)) {
        thisMonthOutflowPaise += amountPaise;
      }
      if (paymentDate === todayStr) {
        todayOutflowPaise += amountPaise;
      }
      if (r.has_receipt) {
        receiptCount += 1;
      }

      if (paymentDate) {
        if (!dailyMap[paymentDate]) {
          dailyMap[paymentDate] = { totalPaise: 0, count: 0 };
        }
        dailyMap[paymentDate].totalPaise += amountPaise;
        dailyMap[paymentDate].count += 1;
      }

      categoryMapHi[catHi] = (categoryMapHi[catHi] || 0) + amountPaise;
      categoryMapEn[catEn] = (categoryMapEn[catEn] || 0) + amountPaise;
      methodMap[method] = (methodMap[method] || 0) + amountPaise;
    }

    const categoriesHi = Object.entries(categoryMapHi)
      .map(([name, valuePaise]) => ({ name, value: valuePaise / 100 }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);

    const categoriesEn = Object.entries(categoryMapEn)
      .map(([name, valuePaise]) => ({ name, value: valuePaise / 100 }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);

    const methods = Object.entries(methodMap).map(([name, valuePaise]) => ({
      name,
      value: valuePaise / 100,
    }));

    return NextResponse.json(
      {
        source: 'supabase',
        truncated,
        totalOutflowPaise,
        totalCount: rows.length,
        thisMonthOutflowPaise,
        todayOutflowPaise,
        receiptCount,
        dailyMap,
        categoriesHi,
        categoriesEn,
        methods,
      },
      { headers: { 'Cache-Control': 'private, max-age=15' } }
    );
  } catch (err: any) {
    console.error('GET /api/reports/summary failed:', err);
    return NextResponse.json({ error: err?.message || 'Report error' }, { status: 500 });
  }
}
