'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { useApp } from '@/context/AppContext';
import { Expense, Category } from '@/types';
import { formatINR, formatDateIST, formatDateTimeIST, DEFAULT_CATEGORIES, getDateStringIST, getTodayIST } from '@/lib/constants';
import { db, deleteExpenseReceipt } from '@/lib/db';
import { ReceiptThumbnail, useReceiptUrl } from '@/components/ReceiptThumbnail';
import {
  Search,
  SlidersHorizontal,
  Download,
  Receipt,
  CheckCircle,
  Clock,
  X,
  RotateCcw,
  Check,
  Calendar,
  ChevronDown,
  Edit3,
  Lock,
  Trash2,
  ZoomIn,
  ZoomOut,
  AlertTriangle,
  FileText,
  FileSpreadsheet,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import EditExpenseModal from '@/components/EditExpenseModal';
import { deleteRemoteExpense, broadcastExpenseChange } from '@/lib/syncEngine';

interface LedgerViewProps {
  expenses: Expense[];
  olderCount?: number;
  windowStartDate?: string | null;
  onLoadOlder?: () => void;
  onLoadAll?: () => void;
  onEnsureDateRange?: (startDate: string) => void;
}

type DatePreset = 'all' | 'today' | 'this_month' | 'custom';

export default function LedgerView({
  expenses,
  olderCount = 0,
  windowStartDate = null,
  onLoadOlder,
  onLoadAll,
  onEnsureDateRange,
}: LedgerViewProps) {
  const { language, currentUser, triggerSync, showToast } = useApp();
  const isHindi = language === 'hi';
  const isOwner = currentUser.role === 'owner' || currentUser.role === 'super_admin';
  const isSuperAdmin = currentUser.role === 'super_admin';

  // Filters State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubmitter, setSelectedSubmitter] = useState<'all' | 'krishna' | 'manu'>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customStartDate, setCustomStartDate] = useState(getDateStringIST(-30));
  const [customEndDate, setCustomEndDate] = useState(getDateStringIST(0));
  const [selectedMethod, setSelectedMethod] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [onlyReceipts, setOnlyReceipts] = useState(false);
  const [sortBy, setSortBy] = useState<'date-desc' | 'date-asc' | 'amount-desc' | 'amount-asc'>('date-desc');

  // Bottom Sheet Filter Modal State
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);

  // Progressive batching for high volume (render 50 at a time for 60fps scrolling)
  const [visibleCount, setVisibleCount] = useState<number>(50);

  // Selected expense for detail popup
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
  const selectedExpenseReceiptUrl = useReceiptUrl(
    'expense',
    selectedExpense?.clientUuid,
    selectedExpense?.hasReceipt,
    selectedExpense?.receiptDataUrl
  );
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [zoomReceiptUrl, setZoomReceiptUrl] = useState<string | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);

  React.useEffect(() => {
    setVisibleCount(50);
  }, [searchQuery, selectedSubmitter, datePreset, customStartDate, customEndDate, selectedMethod, selectedCategory, onlyReceipts, sortBy]);

  React.useEffect(() => {
    if (datePreset === 'custom' && customStartDate && onEnsureDateRange) {
      onEnsureDateRange(customStartDate);
    }
  }, [datePreset, customStartDate, onEnsureDateRange]);

  // Categories list
  const [categories, setCategories] = useState<Category[]>(DEFAULT_CATEGORIES);

  useEffect(() => {
    async function loadCats() {
      try {
        const loaded = await db.categories.toArray();
        if (loaded && loaded.length > 0) setCategories(loaded);
      } catch (e) {}
    }
    loadCats();
  }, []);

  // Calculate Dates for presets
  const todayIST = getDateStringIST(0);
  const currentMonthPrefix = todayIST.substring(0, 7); // YYYY-MM

  // Count active non-default filters
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (selectedSubmitter !== 'all') count++;
    if (datePreset !== 'all') count++;
    if (selectedMethod !== 'all') count++;
    if (selectedCategory !== 'all') count++;
    if (onlyReceipts) count++;
    return count;
  }, [selectedSubmitter, datePreset, selectedMethod, selectedCategory, onlyReceipts]);

  const resetAllFilters = () => {
    setSearchQuery('');
    setSelectedSubmitter('all');
    setDatePreset('all');
    setSelectedMethod('all');
    setSelectedCategory('all');
    setOnlyReceipts(false);
    setSortBy('date-desc');
  };

  // Filtered and Sorted Expenses
  const filteredExpenses = useMemo(() => {
    return expenses
      .filter((e) => {
        // Exclude voided / deleted expenses
        if (e.status === 'voided') return false;

        // 1. Text Search
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchDesc = e.description.toLowerCase().includes(q);
          const matchVendor = e.vendorName?.toLowerCase().includes(q);
          const matchPayer = e.paidByName.toLowerCase().includes(q);
          const matchSubmitter = (e.submittedByName || '').toLowerCase().includes(q);
          const matchCat = (e.categoryNameHi || e.categoryName || '').toLowerCase().includes(q);
          if (!matchDesc && !matchVendor && !matchPayer && !matchSubmitter && !matchCat) return false;
        }

        // 2. Submitter Filter (Manu Shukla vs कृष्ण मुरारी तिवारी)
        if (selectedSubmitter === 'krishna') {
          const isKrishna =
            e.submittedByUserId === '11111111-1111-1111-1111-111111111111' ||
            e.paidByUserId === '11111111-1111-1111-1111-111111111111' ||
            /कृष्ण|krishna|murari|tiwari/i.test(e.submittedByName || '') ||
            /कृष्ण|krishna|murari|tiwari/i.test(e.paidByName || '');
          if (!isKrishna) return false;
        } else if (selectedSubmitter === 'manu') {
          const isManu =
            e.submittedByUserId === '22222222-2222-2222-2222-222222222222' ||
            e.paidByUserId === '22222222-2222-2222-2222-222222222222' ||
            /manu|shukla/i.test(e.submittedByName || '') ||
            /manu|shukla/i.test(e.paidByName || '');
          if (!isManu) return false;
        }

        // 3. Date Filter
        if (datePreset === 'today') {
          if (e.paymentDate !== todayIST) return false;
        } else if (datePreset === 'this_month') {
          if (!e.paymentDate.startsWith(currentMonthPrefix)) return false;
        } else if (datePreset === 'custom') {
          if (customStartDate && e.paymentDate < customStartDate) return false;
          if (customEndDate && e.paymentDate > customEndDate) return false;
        }

        // 3. Payment method filter
        if (selectedMethod !== 'all' && e.paymentMethod !== selectedMethod) return false;

        // 4. Category filter
        if (selectedCategory !== 'all' && e.categoryId !== selectedCategory) return false;

        // 5. Receipt filter
        if (onlyReceipts && !e.hasReceipt) return false;

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'date-desc') {
          return new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime();
        }
        if (sortBy === 'date-asc') {
          return new Date(a.paymentDate).getTime() - new Date(b.paymentDate).getTime();
        }
        if (sortBy === 'amount-desc') {
          return b.amountPaise - a.amountPaise;
        }
        if (sortBy === 'amount-asc') {
          return a.amountPaise - b.amountPaise;
        }
        return 0;
      });
  }, [
    expenses,
    searchQuery,
    selectedSubmitter,
    datePreset,
    customStartDate,
    customEndDate,
    selectedMethod,
    selectedCategory,
    onlyReceipts,
    sortBy,
    todayIST,
    currentMonthPrefix,
  ]);

  // Aggregate Totals
  const totalAmountPaise = useMemo(() => {
    return filteredExpenses
      .filter((e) => e.status !== 'voided')
      .reduce((sum, e) => sum + e.amountPaise, 0);
  }, [filteredExpenses]);

  const pendingCount = useMemo(() => {
    return filteredExpenses.filter((e) => e.verificationStatus === 'pending' && e.status !== 'voided').length;
  }, [filteredExpenses]);

  const verifiedCount = useMemo(() => {
    return filteredExpenses.filter((e) => e.verificationStatus === 'verified' && e.status !== 'voided').length;
  }, [filteredExpenses]);

  // Date Timeline Grouping for Sticky Headers
  const groupedExpenses = useMemo(() => {
    const sliced = filteredExpenses.slice(0, visibleCount);
    const groups: { date: string; label: string; totalPaise: number; items: Expense[] }[] = [];
    const yesterdayIST = getDateStringIST(-1);

    for (const exp of sliced) {
      const existing = groups.find((g) => g.date === exp.paymentDate);
      if (existing) {
        existing.items.push(exp);
        existing.totalPaise += exp.amountPaise;
      } else {
        let label = formatDateIST(exp.paymentDate, isHindi ? 'hi' : 'en');
        if (exp.paymentDate === todayIST) {
          label = isHindi ? 'आज (Today) • ' + label : 'Today • ' + label;
        } else if (exp.paymentDate === yesterdayIST) {
          label = isHindi ? 'कल (Yesterday) • ' + label : 'Yesterday • ' + label;
        }

        groups.push({
          date: exp.paymentDate,
          label,
          totalPaise: exp.amountPaise,
          items: [exp],
        });
      }
    }
    return groups;
  }, [filteredExpenses, visibleCount, isHindi, todayIST]);

  // Handle Approve action
  const handleApprove = async (clientUuid: string) => {
    try {
      await db.expenses.update(clientUuid, {
        verificationStatus: 'verified',
        verifiedByUserId: currentUser.id,
        verifiedAt: new Date().toISOString(),
        syncStatus: 'pending',
      });

      // Immediately broadcast approval and trigger sync across devices
      broadcastExpenseChange();
      if (typeof window !== 'undefined' && navigator.onLine) {
        triggerSync();
      }

      if (selectedExpense && selectedExpense.clientUuid === clientUuid) {
        setSelectedExpense((prev) => (prev ? { ...prev, verificationStatus: 'verified' } : null));
      }

      try {
        confetti({
          particleCount: 50,
          spread: 45,
          origin: { y: 0.8 },
        });
      } catch (e) {}
    } catch (err) {
      console.error('Failed to approve expense:', err);
    }
  };

  // Handle Delete action
  const handleDeleteExpense = async (clientUuid: string) => {
    if (selectedExpense?.verificationStatus === 'verified' && !isSuperAdmin) {
      alert(isHindi ? 'मंजूरशुदा खर्च को डिलीट नहीं किया जा सकता।' : 'Approved expenses cannot be deleted.');
      return;
    }

    const isApproved = selectedExpense?.verificationStatus === 'verified';
    const confirmText = isHindi
      ? isApproved
        ? '⚡ सुपर एडमिन: क्या आप वाकई इस मंजूरशुदा खर्च को हमेशा के लिए डिलीट करना चाहते हैं?'
        : 'क्या आप इस खर्च को हमेशा के लिए हटाना (Delete) चाहते हैं?'
      : isApproved
      ? '⚡ Super Admin: Are you sure you want to permanently DELETE this APPROVED expense?'
      : 'Are you sure you want to permanently delete this expense?';
    if (!confirm(confirmText)) return;

    try {
      if (typeof window !== 'undefined' && navigator.onLine) {
        await db.expenses.delete(clientUuid);
        await deleteExpenseReceipt(clientUuid);
        await deleteRemoteExpense(clientUuid);
      } else {
        await db.expenses.update(clientUuid, {
          status: 'voided',
          syncStatus: 'pending',
        });
      }
      setSelectedExpense(null);
    } catch (err) {
      console.error('Failed to delete expense:', err);
    }
  };

  // Helper to format date as DD/MM/YY for CSV & PDF exports
  const formatExportDate = (dateStr: string): string => {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const [y, m, d] = parts;
      const yy = y.length === 4 ? y.slice(2) : y;
      return `${d}/${m}/${yy}`;
    }
    return dateStr;
  };

  // Export to CSV: uses server-side export endpoint when online and older rows are outside the RAM window
  const handleExportCSV = () => {
    const needsServerExport =
      olderCount > 0 &&
      typeof window !== 'undefined' &&
      navigator.onLine &&
      (datePreset === 'all' || (datePreset === 'custom' && windowStartDate && customStartDate < windowStartDate));

    if (needsServerExport) {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (selectedSubmitter !== 'all') params.set('submitter', selectedSubmitter);
      if (datePreset === 'custom') {
        if (customStartDate) params.set('startDate', customStartDate);
        if (customEndDate) params.set('endDate', customEndDate);
      }
      if (selectedMethod !== 'all') params.set('method', selectedMethod);
      if (selectedCategory !== 'all') params.set('category', selectedCategory);
      if (onlyReceipts) params.set('onlyReceipts', '1');
      params.set('sortBy', sortBy);

      const link = document.createElement('a');
      link.setAttribute('href', `/api/export/expenses?${params.toString()}`);
      link.setAttribute('download', `SoulDive_Expenses_${getTodayIST()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    if (filteredExpenses.length === 0) {
      alert(isHindi ? 'निर्यात करने के लिए कोई रिकॉर्ड नहीं है।' : 'No records to export.');
      return;
    }

    const headers = [
      'Date',
      'Description',
      'Vendor',
      'Amount (INR)',
      'Payment Method',
      'Submitted By',
      'Has Receipt',
    ];

    const rows = filteredExpenses.map((e) => [
      formatExportDate(e.paymentDate),
      `"${e.description.replace(/"/g, '""')}"`,
      `"${(e.vendorName || '').replace(/"/g, '""')}"`,
      (e.amountPaise / 100).toFixed(2),
      e.paymentMethod,
      `"${e.submittedByName || e.paidByName}"`,
      e.hasReceipt ? 'Yes' : 'No',
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      encodeURIComponent([headers.join(','), ...rows.map((r) => r.join(','))].join('\n'));
    const link = document.createElement('a');
    link.setAttribute('href', csvContent);
    link.setAttribute('download', `SoulDive_Expenses_${getTodayIST()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Export to PDF (A4 Printable Ledger Statement)
  const handleExportPDF = () => {
    if (filteredExpenses.length === 0) {
      alert(isHindi ? 'निर्यात करने के लिए कोई रिकॉर्ड नहीं है।' : 'No records to export.');
      return;
    }

    const totalINR = (totalAmountPaise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const activeFilterDesc: string[] = [];
    if (selectedSubmitter === 'krishna') {
      activeFilterDesc.push(isHindi ? 'दर्जकर्ता: कृष्ण मुरारी तिवारी' : 'Submitted By: Krishn Murari Tiwari');
    } else if (selectedSubmitter === 'manu') {
      activeFilterDesc.push('Submitted By: Manu Shukla');
    }

    if (activeDateLabel) {
      activeFilterDesc.push(`${isHindi ? 'तारीख' : 'Date'}: ${activeDateLabel}`);
    }

    if (selectedMethod !== 'all') {
      activeFilterDesc.push(`${isHindi ? 'माध्यम' : 'Method'}: ${selectedMethod.toUpperCase()}`);
    }

    const filterText =
      activeFilterDesc.length > 0
        ? activeFilterDesc.join(' • ')
        : isHindi
        ? 'सभी रिकॉर्ड (All Records)'
        : 'All Records';

    const printHtml = `<!DOCTYPE html>
<html lang="${language}">
  <head>
    <meta charset="utf-8"/>
    <title>Soul Dive Water Park — Expense Statement</title>
    <style>
      @page {
        size: A4 portrait;
        margin: 12mm 15mm;
      }
      * {
        box-sizing: border-box;
      }
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Devanagari", sans-serif;
        color: #0f172a;
        margin: 0;
        padding: 0;
        background: #ffffff;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .header {
        border-bottom: 2px solid #0891b2;
        padding-bottom: 12px;
        margin-bottom: 16px;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
      }
      .brand h1 {
        margin: 0;
        font-size: 22px;
        color: #083344;
        font-weight: 800;
        letter-spacing: -0.5px;
      }
      .brand p {
        margin: 3px 0 0;
        font-size: 12px;
        color: #0891b2;
        font-weight: 600;
      }
      .meta {
        text-align: right;
        font-size: 11px;
        color: #64748b;
        line-height: 1.5;
      }
      .meta strong {
        color: #0f172a;
      }
      .summary-box {
        background: #f0fdfa;
        border: 1px solid #ccfbf1;
        border-radius: 8px;
        padding: 10px 14px;
        margin-bottom: 16px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .summary-item .label {
        font-size: 10px;
        color: #0d9488;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.5px;
      }
      .summary-item .val {
        font-size: 20px;
        font-weight: 900;
        color: #134e4a;
      }
      .summary-filter {
        font-size: 11px;
        color: #0f766e;
        font-weight: 600;
        text-align: right;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
      }
      th {
        background: #083344;
        color: #ffffff;
        font-weight: 700;
        text-align: left;
        padding: 8px 10px;
        border: 1px solid #083344;
      }
      th.num, td.num {
        text-align: right;
      }
      th.center, td.center {
        text-align: center;
      }
      td {
        padding: 7px 10px;
        border-bottom: 1px solid #e2e8f0;
        color: #1e293b;
      }
      tr:nth-child(even) td {
        background-color: #f8fafc;
      }
      .total-row td {
        background-color: #f1f5f9;
        font-weight: 800;
        font-size: 12px;
        border-top: 2px solid #0891b2;
        border-bottom: 2px solid #0891b2;
        color: #0f172a;
      }
      .footer {
        margin-top: 32px;
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        font-size: 10px;
        color: #94a3b8;
        page-break-inside: avoid;
      }
      .sig-line {
        border-top: 1px solid #94a3b8;
        width: 180px;
        text-align: center;
        padding-top: 6px;
        font-size: 10px;
        color: #475569;
        font-weight: 600;
      }
    </style>
  </head>
  <body>
    <div class="header">
      <div class="brand">
        <h1>Soul Dive Water Park</h1>
        <p>${isHindi ? 'खर्च लेजर विवरण (Expense Statement)' : 'Expense Ledger Statement'}</p>
      </div>
      <div class="meta">
        <div><strong>${isHindi ? 'दिनांक' : 'Date'}:</strong> ${formatExportDate(getTodayIST())}</div>
        <div><strong>${isHindi ? 'कुल प्रविष्टियां' : 'Total Entries'}:</strong> ${filteredExpenses.length}</div>
      </div>
    </div>

    <div class="summary-box">
      <div class="summary-item">
        <div class="label">${isHindi ? 'कुल खर्च (Total Spend)' : 'Total Spend'}</div>
        <div class="val">₹${totalINR}</div>
      </div>
      <div class="summary-filter">
        ${filterText}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 32px;" class="center">#</th>
          <th style="width: 80px;">${isHindi ? 'तारीख' : 'Date'}</th>
          <th>${isHindi ? 'विवरण' : 'Description'}</th>
          <th>${isHindi ? 'वेंडर' : 'Vendor'}</th>
          <th class="center" style="width: 65px;">${isHindi ? 'माध्यम' : 'Method'}</th>
          <th style="width: 110px;">${isHindi ? 'दर्जकर्ता' : 'Submitted By'}</th>
          <th class="num" style="width: 90px;">${isHindi ? 'रकम (₹)' : 'Amount (₹)'}</th>
        </tr>
      </thead>
      <tbody>
        ${filteredExpenses
          .map(
            (e, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>${formatExportDate(e.paymentDate)}</td>
            <td style="font-weight: 600;">${e.description}</td>
            <td>${e.vendorName || '—'}</td>
            <td class="center" style="text-transform: uppercase; font-size: 10px;">${e.paymentMethod}</td>
            <td>${e.submittedByName || e.paidByName}</td>
            <td class="num" style="font-weight: 700;">₹${(e.amountPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
          </tr>
        `
          )
          .join('')}
        <tr class="total-row">
          <td colspan="6" style="text-align: right; padding-right: 14px;">${isHindi ? 'कुल योग (Grand Total):' : 'Grand Total:'}</td>
          <td class="num">₹${totalINR}</td>
        </tr>
      </tbody>
    </table>

    <div class="footer">
      <div>
        Soul Dive Water Park Ledger • Generated on ${formatExportDate(getTodayIST())}
      </div>
      <div class="sig-line">
        ${isHindi ? 'हस्ताक्षर / अधिकृत मुहर' : 'Authorized Signature'}
      </div>
    </div>
  </body>
</html>`;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(printHtml);
      doc.close();

      setTimeout(() => {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
        setTimeout(() => {
          document.body.removeChild(iframe);
        }, 1500);
      }, 300);
    }
  };

  const datePresets: { id: DatePreset; labelEn: string; labelHi: string }[] = [
    { id: 'all', labelEn: 'All Time', labelHi: 'सभी समय' },
    { id: 'today', labelEn: 'Today', labelHi: 'आज' },
    { id: 'this_month', labelEn: 'This Month', labelHi: 'इस महीने' },
    { id: 'custom', labelEn: 'Custom 📅', labelHi: 'कस्टम तारीख 📅' },
  ];

  // Helper for active date label
  const activeDateLabel = useMemo(() => {
    const found = datePresets.find((p) => p.id === datePreset);
    if (!found || found.id === 'all') return null;
    return isHindi ? found.labelHi : found.labelEn;
  }, [datePreset, isHindi]);

  return (
    <div className="space-y-3.5">
      {/* 1. Ultra-Clean Top Bar (Single Row Only!) */}
      <div className="bg-white p-2.5 sm:p-3 rounded-2xl border border-slate-200/90 shadow-sm flex items-center gap-2">
        {/* Search Input */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder={isHindi ? 'खर्च, वेंडर, श्रेणी खोजें...' : 'Search expenses...'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-7 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium outline-none focus:border-cyan-500 focus:bg-white transition-colors"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Filter Trigger Button with badge count */}
        <button
          onClick={() => setIsFilterSheetOpen(true)}
          className={`relative flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-all active:scale-95 ${
            activeFiltersCount > 0
              ? 'bg-cyan-50 border-cyan-400 text-cyan-900 shadow-sm'
              : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-700" />
          <span className="hidden sm:inline">{isHindi ? 'फिल्टर' : 'Filters'}</span>
          {activeFiltersCount > 0 && (
            <span className="px-1.5 py-0.2 bg-cyan-700 text-white rounded-full text-[10px] font-black leading-tight">
              {activeFiltersCount}
            </span>
          )}
        </button>

        {/* Export Dropdown (PDF Statement & CSV Excel) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsExportMenuOpen((prev) => !prev)}
            className="p-2 sm:px-3 sm:py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 text-xs font-bold transition-colors flex items-center gap-1.5 shadow-sm active:scale-95"
            title="Export"
          >
            <Download className="w-4 h-4 text-cyan-400" />
            <span className="hidden sm:inline">{isHindi ? 'एक्सपोर्ट' : 'Export'}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-150 ${isExportMenuOpen ? 'rotate-180' : ''}`} />
          </button>

          {isExportMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setIsExportMenuOpen(false)} />
              <div className="absolute right-0 top-full mt-1.5 w-48 bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700/80 p-1.5 z-40 animate-in fade-in zoom-in-95 duration-100 space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsExportMenuOpen(false);
                    handleExportPDF();
                  }}
                  className="w-full px-3 py-2.5 rounded-xl hover:bg-slate-800 text-left text-xs font-bold flex items-center gap-2.5 text-slate-100 transition-colors active:scale-98"
                >
                  <div className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center flex-shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="leading-tight text-white font-bold">{isHindi ? 'PDF स्टेटमेंट' : 'PDF Statement'}</p>
                    <p className="text-[10px] text-slate-400 font-normal">{isHindi ? 'A4 प्रिंट / शेयर' : 'A4 Print / Share'}</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsExportMenuOpen(false);
                    handleExportCSV();
                  }}
                  className="w-full px-3 py-2.5 rounded-xl hover:bg-slate-800 text-left text-xs font-bold flex items-center gap-2.5 text-slate-100 transition-colors active:scale-98"
                >
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center flex-shrink-0">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="leading-tight text-white font-bold">{isHindi ? 'Excel / CSV फ़ाइल' : 'Excel / CSV File'}</p>
                    <p className="text-[10px] text-slate-400 font-normal">{isHindi ? 'स्प्रेडशीट डेटा' : 'Spreadsheet data'}</p>
                  </div>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 2. Active Filter Pills (Shown only when active filters exist) */}
      {(activeFiltersCount > 0 || searchQuery) && (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          {selectedSubmitter !== 'all' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cyan-100 text-cyan-900 text-[11px] font-bold border border-cyan-200 animate-in fade-in">
              <span>👤 {selectedSubmitter === 'krishna' ? 'कृष्ण मुरारी तिवारी' : 'Manu Shukla'}</span>
              <button
                onClick={() => setSelectedSubmitter('all')}
                className="hover:text-cyan-950 ml-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {activeDateLabel && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cyan-100 text-cyan-900 text-[11px] font-bold border border-cyan-200 animate-in fade-in">
              <Calendar className="w-3 h-3 text-cyan-700" />
              <span>{activeDateLabel}</span>
              <button
                onClick={() => setDatePreset('all')}
                className="hover:text-cyan-950 ml-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}



          {selectedMethod !== 'all' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-200 text-slate-800 text-[11px] font-bold animate-in fade-in">
              <span className="uppercase">{selectedMethod}</span>
              <button onClick={() => setSelectedMethod('all')} className="hover:text-slate-950 ml-0.5">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {onlyReceipts && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cyan-100 text-cyan-900 text-[11px] font-bold border border-cyan-200 animate-in fade-in">
              <span>{isHindi ? 'सिर्फ बिल' : 'With Receipts'}</span>
              <button onClick={() => setOnlyReceipts(false)} className="hover:text-cyan-950 ml-0.5">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          <button
            onClick={resetAllFilters}
            className="text-[11px] font-bold text-rose-600 hover:text-rose-800 underline ml-1"
          >
            {isHindi ? 'सभी हटाएं (Clear all)' : 'Clear all'}
          </button>
        </div>
      )}

      {/* 3. Sleek Financial Summary Ribbon */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-850 to-cyan-950 p-4 rounded-2xl text-white shadow-md flex items-center justify-between">
        <div>
          <span className="text-[11px] text-cyan-300 font-bold uppercase tracking-wider block">
            {isHindi ? 'कुल खर्च (फिल्टर अनुसार)' : 'Total Spend'}
          </span>
          <span className="text-2xl font-black text-white tracking-tight">
            {formatINR(totalAmountPaise)}
          </span>
        </div>

        <div className="text-right space-y-1">
          <span className="text-xs text-slate-300 font-bold block">
            {filteredExpenses.length} {isHindi ? 'रिकॉर्ड' : 'entries'}
          </span>
          <div className="flex items-center justify-end gap-1.5 text-[10px] font-bold">
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                {pendingCount} {isHindi ? 'बाकी' : 'pending'}
              </span>
            )}
            {verifiedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                {verifiedCount} {isHindi ? 'मंजूर' : 'approved'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 4. Transaction Cards (Visible immediately, no scrolling required!) */}
      <div className="space-y-2.5">
        {filteredExpenses.length === 0 ? (
          <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center shadow-sm">
            <Receipt className="w-10 h-10 text-slate-300 mx-auto mb-2" />
            <h4 className="font-bold text-slate-700 text-sm">
              {isHindi ? 'इस फिल्टर में कोई खर्च नहीं मिला' : 'No expenses match this filter'}
            </h4>
            <p className="text-xs text-slate-400 mt-1">
              {isHindi ? 'कृपया तारीख या अन्य फिल्टर बदलकर देखें।' : 'Try changing your filter settings.'}
            </p>
            {activeFiltersCount > 0 && (
              <button
                onClick={resetAllFilters}
                className="mt-3 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl transition-colors"
              >
                {isHindi ? 'सभी फिल्टर हटाएं' : 'Clear Filters'}
              </button>
            )}
          </div>
        ) : (
          <>
            {groupedExpenses.map((group) => (
              <div key={group.date} className="space-y-2.5">
                {/* Sticky Date Timeline Header */}
                <div className="sticky top-[64px] z-10 py-1.5 px-3.5 bg-slate-100/95 backdrop-blur-md rounded-xl border border-slate-200 flex items-center justify-between text-xs font-bold text-slate-800 shadow-xs">
                  <span className="flex items-center gap-1.5">
                    <span>{group.label}</span>
                    <span className="text-[10px] text-slate-500 font-semibold">({group.items.length})</span>
                  </span>
                  <span className="text-cyan-900 font-black tracking-tight">{formatINR(group.totalPaise)}</span>
                </div>

                {/* Grouped Transaction Cards */}
                <div className="space-y-2">
                  {group.items.map((item) => {
                    const isApproved = item.verificationStatus === 'verified';
                    const isSynced = item.syncStatus === 'synced';
                    const isFailed = item.syncStatus === 'failed';

                    return (
                      <div
                        key={item.clientUuid}
                        onClick={() => setSelectedExpense(item)}
                        className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-sm hover:border-cyan-400 hover:shadow-md transition-all cursor-pointer flex items-center justify-between gap-3 active:scale-[0.99]"
                      >
                        {/* Bill Photo Mini Thumbnail (lazy-loaded from dedicated album store) */}
                        {item.hasReceipt ? (
                          <ReceiptThumbnail
                            kind="expense"
                            clientUuid={item.clientUuid}
                            hasReceipt={item.hasReceipt}
                            inlineFallback={item.receiptDataUrl}
                            onZoom={(url) => {
                              setZoomReceiptUrl(url);
                              setIsZoomed(false);
                            }}
                            className="w-11 h-11 rounded-xl overflow-hidden border border-cyan-200 flex-shrink-0 cursor-pointer shadow-xs hover:scale-105 transition-transform bg-slate-100"
                            title={isHindi ? 'बिल फोटो बड़ा देखें' : 'Tap to zoom bill'}
                          />
                        ) : null}

                        {/* Left: Description, Date, Vendor, Category */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-extrabold text-sm text-slate-900 truncate">{item.description}</span>
                          </div>

                          <p className="text-xs text-slate-500 mt-1 truncate">
                            <span>{formatDateIST(item.paymentDate, language)}</span>
                            <span> • </span>
                            <span className="uppercase">{item.paymentMethod}</span>
                            <span> • </span>
                            <span className="text-slate-700 font-medium">
                              {item.vendorName
                                ? `${item.submittedByName || item.paidByName} (${item.vendorName})`
                                : (item.submittedByName || item.paidByName)}
                            </span>
                          </p>
                        </div>

                        {/* Right: Amount & Status */}
                        <div className="text-right flex flex-col items-end flex-shrink-0">
                          <div className="flex items-center justify-end gap-1.5">
                            <span className="text-base font-black text-slate-900 tracking-tight">
                              {formatINR(item.amountPaise)}
                            </span>

                            {/* Only for pending approval: tiny amber clock. For approved: NOTHING */}
                            {!isApproved && (
                              <span
                                title={isHindi ? 'मंजूरी बाकी (Pending Approval)' : 'Pending Approval'}
                                className="w-4 h-4 rounded-full bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center shadow-xs flex-shrink-0"
                              >
                                <Clock className="w-2.5 h-2.5 text-amber-600 stroke-[2.5]" />
                              </span>
                            )}
                          </div>

                          {/* Cloud Sync Status: Only when offline or failed */}
                          {(!isSynced || isFailed) && (
                            <div className="mt-1 flex flex-col items-end gap-1">
                              {!isSynced && !isFailed && (
                                <span
                                  className="inline-flex items-center gap-1 text-[9px] text-amber-700 font-bold bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 animate-in fade-in"
                                  title={isHindi ? 'फोन में सेव (सिंक बाकी)' : 'Local Only (Pending Sync)'}
                                >
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                  <span>{isHindi ? 'फोन में सेव' : 'Local'}</span>
                                </span>
                              )}

                              {isFailed && (
                                <span
                                  className="inline-flex items-center gap-1 text-[9px] text-rose-700 font-bold bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200"
                                  title={isHindi ? 'सिंक विफल' : 'Sync Failed'}
                                >
                                  <AlertTriangle className="w-2.5 h-2.5 text-rose-500" />
                                  <span>{isHindi ? 'विफल' : 'Failed'}</span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Load More Pagination for Large Transaction Volumes */}
            {filteredExpenses.length > visibleCount && (
              <div className="pt-3 pb-2 text-center space-y-2.5 bg-slate-50 border border-slate-200 rounded-2xl p-4">
                <p className="text-xs text-slate-500 font-medium">
                  {isHindi
                    ? `${filteredExpenses.length} में से पहले ${visibleCount} खर्च दिखाए जा रहे हैं`
                    : `Showing first ${visibleCount} of ${filteredExpenses.length} expenses`}
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + 50)}
                    className="py-2.5 px-4 bg-white border border-cyan-300 hover:border-cyan-500 rounded-xl text-xs font-bold text-cyan-900 shadow-sm transition-all active:scale-95"
                  >
                    {isHindi ? 'और ५० खर्च लोड करें (+50)' : 'Load 50 More'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleCount(filteredExpenses.length)}
                    className="py-2.5 px-3.5 bg-slate-200 hover:bg-slate-300 rounded-xl text-xs font-bold text-slate-700 transition-all active:scale-95"
                  >
                    {isHindi ? `सभी (${filteredExpenses.length}) देखें` : `Show All (${filteredExpenses.length})`}
                  </button>
                </div>
              </div>
            )}

            {/* Expand Dexie History Window for Older Archived Records */}
            {olderCount > 0 && onLoadOlder && onLoadAll && (
              <div className="text-center space-y-2.5 bg-cyan-50/70 border border-cyan-200 rounded-2xl p-4">
                <p className="text-xs text-cyan-900 font-semibold">
                  {isHindi
                    ? `${olderCount} पुराने खर्च फोन मेमोरी में सुरक्षित हैं (अभी लोड नहीं)`
                    : `${olderCount} older entries stored on device (not loaded yet)`}
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={onLoadOlder}
                    className="py-2 px-4 bg-white border border-cyan-400 hover:bg-cyan-50 rounded-xl text-xs font-bold text-cyan-900 shadow-sm transition-all active:scale-95"
                  >
                    {isHindi ? 'पिछले 6 महीने और लोड करें' : 'Load +6 Months'}
                  </button>
                  <button
                    type="button"
                    onClick={onLoadAll}
                    className="py-2 px-3.5 bg-cyan-800 hover:bg-cyan-700 rounded-xl text-xs font-bold text-white transition-all active:scale-95"
                  >
                    {isHindi ? `सभी (${olderCount}) लोड करें` : `Load All Older`}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 5. The Revolut/Apple-Style Filter Bottom Sheet */}
      {isFilterSheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm p-0 animate-in fade-in duration-200">
          <div className="w-full max-w-lg bg-white rounded-t-3xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh] animate-in slide-in-from-bottom duration-300 border-t border-slate-200">
            {/* Sheet Handle & Header */}
            <div className="px-6 pt-3 pb-3 border-b border-slate-100">
              <div className="w-12 h-1.5 bg-slate-300 rounded-full mx-auto mb-3" />
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-extrabold text-base text-slate-900">
                    {isHindi ? 'फिल्टर एवं तारीख' : 'Filters & Date Range'}
                  </h3>
                  <p className="text-xs text-slate-400">
                    {isHindi ? 'अपनी सुविधानुसार खर्च छांटें' : 'Refine ledger results'}
                  </p>
                </div>
                <button
                  onClick={() => setIsFilterSheetOpen(false)}
                  className="p-1 rounded-full hover:bg-slate-100 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>
            </div>

            {/* Scrollable Sheet Content */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* SECTION A: Date Range Presets */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  {isHindi ? 'तारीख का दायरा (Date Range)' : 'Date Range'}
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {datePresets.map((preset) => {
                    const isSelected = datePreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setDatePreset(preset.id)}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all text-center ${
                          isSelected
                            ? 'bg-cyan-700 text-white border-cyan-700 shadow-sm'
                            : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {isHindi ? preset.labelHi : preset.labelEn}
                      </button>
                    );
                  })}
                </div>

                {/* Custom Date Inputs if Custom Selected */}
                {datePreset === 'custom' && (
                  <div className="mt-3 p-3.5 bg-cyan-50/70 border border-cyan-200 rounded-2xl grid grid-cols-2 gap-3 animate-in fade-in duration-150">
                    <div>
                      <label className="block text-[11px] font-bold text-cyan-950 mb-1">
                        {isHindi ? 'तारीख से (From)' : 'From Date'}
                      </label>
                      <input
                        type="date"
                        value={customStartDate}
                        onChange={(e) => setCustomStartDate(e.target.value)}
                        className="w-full px-2.5 py-2 bg-white border border-cyan-300 rounded-xl text-xs font-bold text-slate-800 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-cyan-950 mb-1">
                        {isHindi ? 'तारीख तक (To)' : 'To Date'}
                      </label>
                      <input
                        type="date"
                        value={customEndDate}
                        onChange={(e) => setCustomEndDate(e.target.value)}
                        className="w-full px-2.5 py-2 bg-white border border-cyan-300 rounded-xl text-xs font-bold text-slate-800 outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* SECTION B: Submitter Filter (Who Submitted) */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  {isHindi ? 'दर्जकर्ता (Submitted By)' : 'Who Submitted'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'all' as const, label: isHindi ? 'सभी' : 'All' },
                    { id: 'krishna' as const, label: 'कृष्ण मुरारी' },
                    { id: 'manu' as const, label: 'Manu Shukla' },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSubmitter(s.id)}
                      className={`py-2.5 px-2 rounded-xl text-xs font-bold border transition-all text-center ${
                        selectedSubmitter === s.id
                          ? 'bg-cyan-700 text-white border-cyan-700 shadow-sm'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* SECTION C: Payment Method */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  {isHindi ? 'भुगतान माध्यम (Payment Method)' : 'Payment Method'}
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'cash', label: 'Cash' },
                    { id: 'upi', label: 'UPI' },
                    { id: 'bank_transfer', label: 'Bank' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedMethod(m.id)}
                      className={`py-2 px-2 rounded-xl text-xs font-bold border transition-all text-center ${
                        selectedMethod === m.id
                          ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* SECTION D: Category & Sorting */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    {isHindi ? 'खर्च श्रेणी' : 'Category'}
                  </label>
                  <select
                    value={selectedCategory}
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none"
                  >
                    <option value="all">{isHindi ? 'सभी श्रेणियां' : 'All Categories'}</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {isHindi ? c.nameHi : c.nameEn}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    {isHindi ? 'क्रम (Sort Order)' : 'Sort Order'}
                  </label>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as any)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-none"
                  >
                    <option value="date-desc">{isHindi ? 'तारीख (नया पहले)' : 'Date: Newest'}</option>
                    <option value="date-asc">{isHindi ? 'तारीख (पुराना पहले)' : 'Date: Oldest'}</option>
                    <option value="amount-desc">{isHindi ? 'रकम (अधिक से कम)' : 'Amount: High to Low'}</option>
                    <option value="amount-asc">{isHindi ? 'रकम (कम से अधिक)' : 'Amount: Low to High'}</option>
                  </select>
                </div>
              </div>

              {/* Only With Receipts Toggle */}
              <div className="pt-1">
                <label
                  onClick={() => setOnlyReceipts(!onlyReceipts)}
                  className="flex items-center justify-between p-3 bg-slate-50 rounded-2xl border border-slate-200 cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-cyan-600" />
                    <span className="text-xs font-bold text-slate-800">
                      {isHindi ? 'सिर्फ बिल संलग्न खर्च दिखाएं' : 'Show only expenses with receipts'}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={onlyReceipts}
                    onChange={() => {}}
                    className="w-4 h-4 text-cyan-600 rounded"
                  />
                </label>
              </div>
            </div>

            {/* Bottom Actions */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center gap-3">
              <button
                type="button"
                onClick={resetAllFilters}
                className="py-3 px-4 rounded-2xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100 transition-colors"
              >
                {isHindi ? 'रीसेट (Reset)' : 'Reset'}
              </button>

              <button
                type="button"
                onClick={() => setIsFilterSheetOpen(false)}
                className="flex-1 py-3 px-5 rounded-2xl bg-cyan-700 hover:bg-cyan-600 text-white text-xs font-black shadow-md shadow-cyan-700/20 active:scale-98 transition-all text-center"
              >
                {isHindi ? `लागू करें (${filteredExpenses.length} रिकॉर्ड)` : `Apply (${filteredExpenses.length} entries)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Expense Detail & 1-Click Approval Popup */}
      {selectedExpense && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-100 flex flex-col max-h-[90vh]">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <h3 className="font-bold text-base">{isHindi ? 'खर्च का विवरण' : 'Expense Details'}</h3>
              <button
                onClick={() => setSelectedExpense(null)}
                className="p-1 rounded-full hover:bg-white/10 text-slate-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="text-center py-3 bg-cyan-50/60 rounded-2xl border border-cyan-100">
                <span className="text-xs text-slate-500 font-medium block">
                  {isHindi ? 'रकम (Amount)' : 'Amount'}
                </span>
                <span className="text-3xl font-black text-cyan-900">
                  {formatINR(selectedExpense.amountPaise)}
                </span>
              </div>

              <div className="space-y-2 text-xs bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'विवरण (Purpose):' : 'Purpose:'}</span>
                  <span className="font-bold text-slate-900">{selectedExpense.description}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'दर्जकर्ता (Submitted By):' : 'Submitted By:'}</span>
                  <span className="font-bold text-cyan-800">
                    {selectedExpense.submittedByName || selectedExpense.paidByName}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'श्रेणी (Category):' : 'Category:'}</span>
                  <span className="font-bold text-slate-900">
                    {isHindi ? selectedExpense.categoryNameHi : selectedExpense.categoryName}
                  </span>
                </div>
                {selectedExpense.vendorName && (
                  <div className="flex justify-between py-1 border-b border-slate-200">
                    <span className="text-slate-500">{isHindi ? 'वेंडर (Vendor):' : 'Vendor:'}</span>
                    <span className="font-bold text-slate-900">{selectedExpense.vendorName}</span>
                  </div>
                )}
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'तारीख व समय:' : 'Date & Time:'}</span>
                  <span className="font-bold text-slate-900">
                    {formatDateTimeIST(
                      selectedExpense.paymentDate,
                      selectedExpense.paymentTime || selectedExpense.deviceCreatedAt,
                      language
                    )}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'भुगतान विधि:' : 'Method:'}</span>
                  <span className="font-bold text-slate-900 uppercase">
                    {selectedExpense.paymentMethod}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-500">{isHindi ? 'मंजूरी स्थिति:' : 'Approval Status:'}</span>
                  <span
                    className={`font-black ${
                      selectedExpense.verificationStatus === 'verified'
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {selectedExpense.verificationStatus === 'verified'
                      ? isHindi
                        ? 'मंजूर (Approved ✓)'
                        : 'Approved'
                      : isHindi
                      ? 'मंजूरी बाकी (Pending Approval)'
                      : 'Pending Approval'}
                  </span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-500">{isHindi ? 'क्लाउड सिंक स्थिति:' : 'Cloud Sync:'}</span>
                  <span className="font-bold text-cyan-800 uppercase">
                    {selectedExpense.syncStatus}
                  </span>
                </div>
              </div>

              {selectedExpense.hasReceipt && selectedExpenseReceiptUrl && (
                <div>
                  <span className="text-xs font-bold text-slate-600 block mb-2">
                    {isHindi ? 'बिल की प्रति:' : 'Bill Receipt:'}
                  </span>
                  <div
                    onClick={() => {
                      setZoomReceiptUrl(selectedExpenseReceiptUrl);
                      setIsZoomed(false);
                    }}
                    className="group relative rounded-2xl overflow-hidden border border-slate-200 max-h-52 flex items-center justify-center bg-slate-100 cursor-pointer hover:border-cyan-400 transition-colors"
                    title={isHindi ? 'बड़ा देखने के लिए क्लिक करें' : 'Click to zoom'}
                  >
                    <img
                      src={selectedExpenseReceiptUrl}
                      alt="Bill receipt"
                      className="w-full h-full object-contain"
                    />
                    <div className="absolute inset-0 bg-slate-900/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-bold gap-1.5 backdrop-blur-[2px]">
                      <ZoomIn className="w-4 h-4" />
                      <span>{isHindi ? 'बड़ा देखें (Zoom)' : 'Zoom View'}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {selectedExpense.verificationStatus === 'verified' && !isSuperAdmin ? (
                  <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{isHindi ? 'मंजूरशुदा (परिवर्तन वर्जित)' : 'Approved (Locked)'}</span>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const toEdit = selectedExpense;
                        setSelectedExpense(null);
                        setEditingExpense(toEdit);
                      }}
                      className={`py-2.5 px-3.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 shadow-sm active:scale-95 transition-all ${
                        isSuperAdmin && selectedExpense.verificationStatus === 'verified'
                          ? 'bg-amber-400 hover:bg-amber-300 border-amber-500 text-slate-950 font-black'
                          : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <Edit3 className="w-3.5 h-3.5 text-slate-700" />
                      <span>
                        {isSuperAdmin && selectedExpense.verificationStatus === 'verified'
                          ? isHindi
                            ? '🔓 सुपर सुधार (Override)'
                            : '🔓 Super Edit'
                          : isHindi
                          ? 'सुधारें'
                          : 'Edit'}
                      </span>
                    </button>

                    {isOwner && selectedExpense.verificationStatus === 'pending' && selectedExpense.status !== 'voided' && (
                      <button
                        type="button"
                        onClick={() => handleApprove(selectedExpense.clientUuid)}
                        className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                      >
                        <Check className="w-4 h-4 stroke-[3px]" />
                        <span>{isHindi ? 'मंजूर करें' : 'Approve'}</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              {(selectedExpense.verificationStatus !== 'verified' || isSuperAdmin) && isOwner && (
                <button
                  type="button"
                  onClick={() => handleDeleteExpense(selectedExpense.clientUuid)}
                  className={`py-2.5 px-3.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors ${
                    isSuperAdmin && selectedExpense.verificationStatus === 'verified'
                      ? 'border-rose-400 bg-rose-50 text-rose-800 hover:bg-rose-100'
                      : 'border-rose-300 bg-white hover:bg-rose-50 text-rose-700'
                  }`}
                >
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  <span>
                    {isSuperAdmin && selectedExpense.verificationStatus === 'verified'
                      ? isHindi
                        ? 'सुपर डिलीट'
                        : 'Super Delete'
                      : isHindi
                      ? 'डिलीट करें'
                      : 'Delete'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setSelectedExpense(null)}
                className="py-2.5 px-4 ml-auto rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition-colors"
              >
                {isHindi ? 'बंद करें' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit / Correction Modal */}
      <EditExpenseModal
        isOpen={Boolean(editingExpense)}
        expense={editingExpense}
        onClose={() => setEditingExpense(null)}
      />

      {/* Fullscreen Tap-to-Zoom Receipt Modal */}
      {zoomReceiptUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => {
            setZoomReceiptUrl(null);
            setIsZoomed(false);
          }}
        >
          {/* Top Controls */}
          <div className="absolute top-4 right-4 flex items-center gap-2 z-10">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsZoomed(!isZoomed);
              }}
              className="px-3 py-2 rounded-xl bg-white/20 hover:bg-white/30 text-white backdrop-blur-md transition-all active:scale-95 flex items-center gap-1.5 text-xs font-bold"
              title={isZoomed ? 'Zoom Out' : 'Zoom In'}
            >
              {isZoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
              <span>{isZoomed ? (isHindi ? 'छोटा' : 'Zoom Out') : (isHindi ? 'बड़ा' : 'Zoom In')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setZoomReceiptUrl(null);
                setIsZoomed(false);
              }}
              className="p-2 rounded-xl bg-white/20 hover:bg-white/30 text-white backdrop-blur-md transition-all active:scale-95"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Centered Image with Zoom Toggle */}
          <div
            className={`max-w-4xl max-h-[82vh] overflow-auto rounded-2xl flex items-center justify-center ${
              isZoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
            }`}
            onClick={(e) => {
              e.stopPropagation();
              setIsZoomed(!isZoomed);
            }}
          >
            <img
              src={zoomReceiptUrl}
              alt="Receipt Preview"
              className={`rounded-xl object-contain transition-transform duration-200 select-none shadow-2xl ${
                isZoomed ? 'scale-150 my-16 mx-16' : 'max-h-[80vh] w-auto'
              }`}
            />
          </div>

          <p className="text-white/70 text-xs mt-3 select-none">
            {isHindi ? '🔍 बड़ा/छोटा करने के लिए फोटो पर टैप करें' : '🔍 Tap image to zoom in / out'}
          </p>
        </div>
      )}
    </div>
  );
}
