'use client';

import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/context/AppContext';
import { BankAccount, BankTransfer } from '@/types';
import { db, deleteTransferReceipt } from '@/lib/db';
import { ReceiptThumbnail, useReceiptUrl } from '@/components/ReceiptThumbnail';
import { formatINR, formatDateIST, getDateStringIST, getTodayIST } from '@/lib/constants';
import { deleteRemoteBankTransfer, broadcastTransferChange } from '@/lib/transferSyncEngine';
import {
  buildBankTransfersCsv,
  escapeHtml,
  formatShortDateDDMMYY,
  formatTransferModeLabel,
} from '@/lib/bankTransferUtils';
import BankTransferModal from '@/components/BankTransferModal';
import BankAccountsPage from '@/components/BankAccountsPage';
import {
  ArrowLeft,
  ArrowLeftRight,
  Plus,
  Landmark,
  Download,
  FileText,
  FileSpreadsheet,
  Search,
  X,
  Edit3,
  Trash2,
  RefreshCw,
  Image as ImageIcon,
  ZoomIn,
  ZoomOut,
  ShieldAlert,
  SlidersHorizontal,
  RotateCcw,
} from 'lucide-react';

interface BankTransfersViewProps {
  transfers: BankTransfer[];
  accounts: BankAccount[];
  onBackToExpenses?: () => void;
}

type DateFilter = 'all' | 'this_month' | 'custom';
type TransferSection = 'list' | 'filters' | 'accounts';

export default function BankTransfersView({
  transfers,
  accounts,
  onBackToExpenses,
}: BankTransfersViewProps) {
  const {
    language,
    isOnline,
    transferPendingCount,
    isSyncingTransfers,
    triggerTransferSync,
    showToast,
  } = useApp();
  const isHindi = language === 'hi';

  const [activeSection, setActiveSection] = useState<TransferSection>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [customStart, setCustomStart] = useState(getDateStringIST(-30));
  const [customEnd, setCustomEnd] = useState(getDateStringIST(0));
  const [selectedAccount, setSelectedAccount] = useState<string>('all');
  const [selectedMode, setSelectedMode] = useState<'all' | 'bank_transfer' | 'upi' | 'cheque'>('all');

  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [editingTransfer, setEditingTransfer] = useState<BankTransfer | null>(null);
  const [isExportOpen, setIsExportOpen] = useState(false);

  const [selectedTransfer, setSelectedTransfer] = useState<BankTransfer | null>(null);
  const selectedTransferReceiptUrl = useReceiptUrl(
    'transfer',
    selectedTransfer?.clientUuid,
    selectedTransfer?.hasReceipt,
    selectedTransfer?.receiptDataUrl
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);

  const todayIST = getDateStringIST(0);
  const currentMonthPrefix = todayIST.substring(0, 7);

  // Union of saved accounts + historical recipient account names appearing in transfers
  const allAccountNames = useMemo(() => {
    const names = new Set<string>();
    for (const a of accounts) {
      if (a.name.trim()) names.add(a.name.trim());
    }
    for (const t of transfers) {
      if (t.toAccountName?.trim()) names.add(t.toAccountName.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [accounts, transfers]);

  // Date-filtered transfers (used by By Account breakdown so all accounts stay visible & percentages add to 100%)
  const dateFilteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (t.status === 'voided') return false;
      if (dateFilter === 'this_month') {
        if (!t.transferDate.startsWith(currentMonthPrefix)) return false;
      } else if (dateFilter === 'custom') {
        if (customStart && t.transferDate < customStart) return false;
        if (customEnd && t.transferDate > customEnd) return false;
      }
      return true;
    });
  }, [transfers, dateFilter, customStart, customEnd, currentMonthPrefix]);

  const dateFilteredTotalPaise = useMemo(
    () => dateFilteredTransfers.reduce((sum, t) => sum + t.amountPaise, 0),
    [dateFilteredTransfers]
  );

  // Per-recipient breakdown sorted highest to lowest
  const accountBreakdown = useMemo(() => {
    const map = new Map<string, { name: string; totalPaise: number; count: number; lastDate: string }>();
    for (const t of dateFilteredTransfers) {
      const displayName = (t.toAccountName || 'Unknown').trim();
      const key = displayName.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        prev.totalPaise += t.amountPaise;
        prev.count += 1;
        if (t.transferDate > prev.lastDate) prev.lastDate = t.transferDate;
      } else {
        map.set(key, {
          name: displayName,
          totalPaise: t.amountPaise,
          count: 1,
          lastDate: t.transferDate,
        });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.totalPaise - a.totalPaise)
      .map((item) => ({
        ...item,
        percentage:
          dateFilteredTotalPaise > 0
            ? Math.round((item.totalPaise / dateFilteredTotalPaise) * 100)
            : 0,
      }));
  }, [dateFilteredTransfers, dateFilteredTotalPaise]);

  const filteredTransfers = useMemo(() => {
    return dateFilteredTransfers
      .filter((t) => {
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchTo = (t.toAccountName || '').toLowerCase().includes(q);
          const matchRef = (t.referenceNo || '').toLowerCase().includes(q);
          const matchNotes = (t.notes || '').toLowerCase().includes(q);
          if (!matchTo && !matchRef && !matchNotes) return false;
        }

        if (selectedAccount !== 'all') {
          const target = selectedAccount.toLowerCase();
          if (t.toAccountName.toLowerCase() !== target) {
            return false;
          }
        }

        if (selectedMode !== 'all') {
          if ((t.transferMode || 'bank_transfer') !== selectedMode) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        const dateDiff = new Date(b.transferDate).getTime() - new Date(a.transferDate).getTime();
        if (dateDiff !== 0) return dateDiff;
        return new Date(b.deviceCreatedAt).getTime() - new Date(a.deviceCreatedAt).getTime();
      });
  }, [dateFilteredTransfers, searchQuery, selectedAccount, selectedMode]);

  const totalPaise = useMemo(
    () => filteredTransfers.reduce((sum, t) => sum + t.amountPaise, 0),
    [filteredTransfers]
  );

  // Per-account net summary when a specific account filter is selected
  const selectedAccountStats = useMemo(() => {
    if (selectedAccount === 'all') return null;
    const target = selectedAccount.toLowerCase();
    let inPaise = 0;
    let outPaise = 0;
    for (const t of filteredTransfers) {
      if (t.toAccountName.toLowerCase() === target) inPaise += t.amountPaise;
      if (t.fromAccountName.toLowerCase() === target) outPaise += t.amountPaise;
    }
    return { inPaise, outPaise, netPaise: inPaise - outPaise };
  }, [filteredTransfers, selectedAccount]);

  const groupedTransfers = useMemo(() => {
    const groups: Record<string, BankTransfer[]> = {};
    for (const t of filteredTransfers) {
      const key = t.transferDate;
      if (!groups[key]) groups[key] = [];
      groups[key].push(t);
    }
    return Object.entries(groups)
      .sort(([dA], [dB]) => new Date(dB).getTime() - new Date(dA).getTime())
      .map(([date, items]) => ({
        date,
        label:
          date === todayIST
            ? isHindi ? 'आज' : 'Today'
            : formatDateIST(date, language),
        items,
        totalPaise: items.reduce((s, i) => s + i.amountPaise, 0),
      }));
  }, [filteredTransfers, todayIST, isHindi, language]);

  const handleExportCSV = () => {
    setIsExportOpen(false);
    if (filteredTransfers.length === 0) {
      alert(isHindi ? 'निर्यात करने के लिए कोई रिकॉर्ड नहीं है।' : 'No transfers to export.');
      return;
    }
    const csv = buildBankTransfersCsv(filteredTransfers);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `SoulDive_Bank_Transfers_${getTodayIST()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportPDF = () => {
    setIsExportOpen(false);
    if (filteredTransfers.length === 0) {
      alert(isHindi ? 'निर्यात करने के लिए कोई रिकॉर्ड नहीं है।' : 'No transfers to export.');
      return;
    }

    const totalINR = (totalPaise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const filterParts: string[] = [];
    if (dateFilter === 'this_month') {
      filterParts.push(isHindi ? 'इस महीने' : 'This Month');
    } else if (dateFilter === 'custom') {
      filterParts.push(`${formatShortDateDDMMYY(customStart)} - ${formatShortDateDDMMYY(customEnd)}`);
    }
    if (selectedAccount !== 'all') {
      filterParts.push(`${isHindi ? 'खाता' : 'Account'}: ${escapeHtml(selectedAccount)}`);
    }
    const filterText = filterParts.length > 0 ? filterParts.join(' • ') : isHindi ? 'सभी रिकॉर्ड' : 'All Records';

    const printHtml = `<!DOCTYPE html>
<html lang="${language}">
  <head>
    <meta charset="utf-8"/>
    <title>Soul Dive Water Park — Bank Transfer Statement</title>
    <style>
      @page { size: A4 portrait; margin: 12mm 15mm; }
      * { box-sizing: border-box; }
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Devanagari", sans-serif;
        color: #0f172a; margin: 0; padding: 0; background: #fff;
        -webkit-print-color-adjust: exact; print-color-adjust: exact;
      }
      .header {
        border-bottom: 2px solid #4f46e5;
        padding-bottom: 12px; margin-bottom: 16px;
        display: flex; justify-content: space-between; align-items: flex-start;
      }
      .brand h1 { margin: 0; font-size: 20px; color: #1e1b4b; }
      .brand p { margin: 3px 0 0; font-size: 12px; color: #475569; }
      .badge {
        display: inline-block; margin-top: 6px; padding: 2px 8px; border-radius: 999px;
        background: #eef2ff; color: #4338ca; font-size: 10px; font-weight: 700;
        border: 1px solid #c7d2fe;
      }
      .meta { text-align: right; font-size: 11px; color: #475569; line-height: 1.5; }
      .summary-box {
        background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 10px;
        padding: 12px 16px; margin-bottom: 16px;
        display: flex; justify-content: space-between; align-items: center;
      }
      .summary-box .label { font-size: 10px; font-weight: 700; color: #4338ca; text-transform: uppercase; }
      .summary-box .val { font-size: 22px; font-weight: 900; color: #1e1b4b; }
      .summary-filter { font-size: 11px; color: #334155; font-weight: 600; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      thead { background: #1e1b4b; color: #fff; }
      th, td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
      th.num, td.num { text-align: right; white-space: nowrap; }
      th.center, td.center { text-align: center; }
      tbody tr:nth-child(even) { background: #f8fafc; }
      .total-row td { background: #eef2ff !important; font-weight: 800; color: #1e1b4b; border-top: 2px solid #4f46e5; }
      .footer { margin-top: 28px; display: flex; justify-content: space-between; align-items: flex-end; font-size: 10px; color: #64748b; }
      .sig-line { border-top: 1px solid #94a3b8; width: 180px; text-align: center; padding-top: 6px; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="header">
      <div class="brand">
        <h1>Soul Dive Water Park</h1>
        <p>${isHindi ? 'बैंक-टू-बैंक ट्रांसफर विवरण' : 'Bank-to-Bank Transfer Statement'}</p>
        <span class="badge">${isHindi ? 'खर्च लेजर से अलग (Not an Expense)' : 'Separate from Expense Ledger'}</span>
      </div>
      <div class="meta">
        <div><strong>${isHindi ? 'दिनांक' : 'Date'}:</strong> ${formatShortDateDDMMYY(getTodayIST())}</div>
        <div><strong>${isHindi ? 'कुल प्रविष्टियां' : 'Total Entries'}:</strong> ${filteredTransfers.length}</div>
      </div>
    </div>

    <div class="summary-box">
      <div>
        <div class="label">${isHindi ? 'कुल ट्रांसफर राशि' : 'Total Transferred'}</div>
        <div class="val">₹${totalINR}</div>
      </div>
      <div class="summary-filter">${filterText}</div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="center" style="width: 30px;">#</th>
          <th style="width: 72px;">${isHindi ? 'तारीख' : 'Date'}</th>
          <th>${isHindi ? 'किस खाते में (To)' : 'To Account'}</th>
          <th class="center" style="width: 60px;">${isHindi ? 'माध्यम' : 'Mode'}</th>
          <th>${isHindi ? 'UTR / रेफरेंस' : 'UTR / Ref'}</th>
          <th>${isHindi ? 'नोट' : 'Notes'}</th>
          <th class="num" style="width: 95px;">${isHindi ? 'रकम (₹)' : 'Amount (₹)'}</th>
        </tr>
      </thead>
      <tbody>
        ${filteredTransfers
        .map(
          (t, idx) => `
          <tr>
            <td class="center">${idx + 1}</td>
            <td>${formatShortDateDDMMYY(t.transferDate)}</td>
            <td style="font-weight: 600;">${escapeHtml(t.toAccountName)}</td>
            <td class="center" style="font-size: 10px; font-weight: 700;">${escapeHtml(formatTransferModeLabel(t.transferMode, isHindi))}</td>
            <td>${escapeHtml(t.referenceNo || '—')}</td>
            <td>${escapeHtml(t.notes || '—')}</td>
            <td class="num" style="font-weight: 700;">₹${(t.amountPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
          </tr>
        `
        )
        .join('')}
        <tr class="total-row">
          <td colspan="6" style="text-align: right; padding-right: 12px;">${isHindi ? 'कुल योग (Grand Total):' : 'Grand Total:'}</td>
          <td class="num">₹${totalINR}</td>
        </tr>
      </tbody>
    </table>

    <div class="footer">
      <div>Soul Dive Water Park • Bank Transfer Register • ${formatShortDateDDMMYY(getTodayIST())}</div>
      <div class="sig-line">${isHindi ? 'हस्ताक्षर / अधिकृत मुहर' : 'Authorized Signature'}</div>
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

  const handleDeleteTransfer = async (transfer: BankTransfer) => {
    try {
      // Mark voided & pending first so flaky networks retry deletion instead of resurrecting the row
      await db.bankTransfers.update(transfer.clientUuid, {
        status: 'voided',
        syncStatus: 'pending',
      });
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const deletedRemote = await deleteRemoteBankTransfer(transfer.clientUuid);
        if (deletedRemote) {
          await db.bankTransfers.delete(transfer.clientUuid);
          await deleteTransferReceipt(transfer.clientUuid);
        }
      }
      broadcastTransferChange();
      setSelectedTransfer(null);
      setConfirmDelete(false);
      showToast(isHindi ? 'ट्रांसफर हटा दिया गया' : 'Transfer deleted');
    } catch (err) {
      console.error('Failed to delete transfer:', err);
    }
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchQuery.trim()) count++;
    if (dateFilter !== 'all') count++;
    if (selectedMode !== 'all') count++;
    if (selectedAccount !== 'all') count++;
    return count;
  }, [searchQuery, dateFilter, selectedMode, selectedAccount]);

  const resetAllFilters = () => {
    setSearchQuery('');
    setDateFilter('all');
    setSelectedMode('all');
    setSelectedAccount('all');
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Single contextual native header row */}
      <div className="flex items-center gap-2.5 px-0.5">
        <button
          type="button"
          onClick={() => {
            if (activeSection === 'accounts') {
              setActiveSection('list');
            } else {
              onBackToExpenses?.();
            }
          }}
          aria-label={
            activeSection === 'accounts'
              ? isHindi ? 'ट्रांसफर पर लौटें' : 'Back to Transfers'
              : isHindi ? 'खर्च पर लौटें' : 'Back to Expenses'
          }
          className="w-8 h-8 rounded-full bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-700 flex items-center justify-center shadow-xs active:scale-95 transition-all flex-shrink-0"
        >
          <ArrowLeft className="w-4 h-4 stroke-[2.5px]" />
        </button>
        <h2 className="text-lg font-black text-indigo-950 truncate">
          {activeSection === 'accounts'
            ? isHindi ? 'बैंक खाते' : 'Bank Accounts'
            : isHindi ? 'बैंक ट्रांसफर' : 'Bank Transfers'}
        </h2>
      </div>

      {activeSection === 'accounts' ? (
        <BankAccountsPage
          accounts={accounts}
          transfers={transfers}
          onViewAccountTransfers={(accName) => {
            setSelectedAccount(accName);
            setActiveSection('list');
          }}
        />
      ) : (
        <>
      {/* 1. Distinct Indigo Summary Hero Card */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-5 shadow-lg border border-indigo-800/40 relative">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-[10px] font-bold text-indigo-200 tracking-wide">
              <ShieldAlert className="w-3 h-3 text-indigo-300" />
              {isHindi ? 'खर्च रिपोर्ट से बिल्कुल अलग' : 'Separate from Expenses'}
            </span>
            <p className="text-3xl font-black tracking-tight mt-2 text-white">
              {formatINR(totalPaise)}
            </p>
            <p className="text-xs text-indigo-200/80 font-medium mt-0.5">
              {filteredTransfers.length}{' '}
              {isHindi ? 'बैंक ट्रांसफर रिकॉर्ड' : filteredTransfers.length === 1 ? 'transfer' : 'transfers'}
              {selectedAccountStats && (
                <span>
                  {' • '}
                  <span className="text-indigo-200 font-bold">
                    {selectedAccount}
                  </span>
                </span>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => triggerTransferSync()}
            disabled={!isOnline || isSyncingTransfers}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-indigo-200 disabled:opacity-40 transition-colors"
            title={isHindi ? 'ट्रांसफर सिंक करें' : 'Sync transfers'}
          >
            <RefreshCw className={`w-4 h-4 ${isSyncingTransfers ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Action Row */}
        <div className="grid grid-cols-3 gap-2 mt-4">
          <button
            type="button"
            onClick={() => {
              setEditingTransfer(null);
              setIsTransferModalOpen(true);
            }}
            className="py-2.5 px-3 rounded-2xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-md active:scale-95 transition-all"
          >
            <Plus className="w-4 h-4 stroke-[3px]" />
            <span>{isHindi ? 'नया ट्रांसफर' : 'Transfer'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('accounts')}
            className="py-2.5 px-3 rounded-2xl bg-white/10 hover:bg-white/20 border border-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
          >
            <Landmark className="w-4 h-4 text-indigo-300" />
            <span>{isHindi ? 'खाते' : 'Accounts'}</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setIsExportOpen((prev) => !prev)}
              className="w-full py-2.5 px-3 rounded-2xl bg-white/10 hover:bg-white/20 border border-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-95 transition-all"
            >
              <Download className="w-4 h-4 text-indigo-300" />
              <span>{isHindi ? 'एक्सपोर्ट' : 'Export'}</span>
            </button>

            {isExportOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setIsExportOpen(false)} />
                <div className="absolute right-0 mt-2 w-48 bg-white text-slate-900 rounded-2xl shadow-xl border border-slate-200 overflow-hidden z-30 animate-in fade-in zoom-in-95 duration-150">
                  <button
                    type="button"
                    onClick={handleExportPDF}
                    className="w-full px-4 py-3 text-left text-xs font-bold hover:bg-indigo-50 flex items-center gap-2.5 border-b border-slate-100"
                  >
                    <FileText className="w-4 h-4 text-rose-600" />
                    <div>
                      <p>{isHindi ? 'PDF स्टेटमेंट' : 'PDF Statement'}</p>
                      <p className="text-[10px] text-slate-400 font-normal">
                        {isHindi ? 'प्रिंट तैयार रिपोर्ट' : 'Print-ready A4'}
                      </p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCSV}
                    className="w-full px-4 py-3 text-left text-xs font-bold hover:bg-indigo-50 flex items-center gap-2.5"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <div>
                      <p>{isHindi ? 'Excel / CSV फ़ाइल' : 'Excel / CSV File'}</p>
                      <p className="text-[10px] text-slate-400 font-normal">
                        {isHindi ? 'स्प्रेडशीट डेटा' : 'Spreadsheet data'}
                      </p>
                    </div>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Pending transfer sync notice (kept isolated from main Header expense badge) */}
      {isOnline && transferPendingCount > 0 && (
        <div className="p-3 rounded-2xl bg-indigo-50 border border-indigo-200 flex items-center justify-between text-xs text-indigo-900 font-semibold">
          <span className="flex items-center gap-2">
            <RefreshCw className={`w-3.5 h-3.5 text-indigo-600 ${isSyncingTransfers ? 'animate-spin' : ''}`} />
            {isHindi
              ? `${transferPendingCount} ट्रांसफर अपडेट सिंक हो रहे हैं`
              : `${transferPendingCount} transfer update(s) pending sync`}
          </span>
          <button
            type="button"
            onClick={() => triggerTransferSync()}
            className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold"
          >
            {isHindi ? 'सिंक' : 'Sync'}
          </button>
        </div>
      )}

      {/* Section Toggle: Transfers vs Filters (keeps main Transfers list completely clean) */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-indigo-50/80 border border-indigo-100">
        <button
          type="button"
          onClick={() => setActiveSection('list')}
          className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${activeSection === 'list'
            ? 'bg-white text-indigo-900 shadow-sm'
            : 'text-indigo-700/70 hover:text-indigo-900'
            }`}
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          <span>{isHindi ? 'ट्रांसफर' : 'Transfers'}</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('filters')}
          className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${activeSection === 'filters'
            ? 'bg-white text-indigo-900 shadow-sm'
            : 'text-indigo-700/70 hover:text-indigo-900'
            }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>{isHindi ? 'फिल्टर' : 'Filters'}</span>
          {activeFiltersCount > 0 && (
            <span className="min-w-[18px] h-[16px] px-1 rounded-full bg-indigo-600 text-white text-[10px] leading-none font-black inline-flex items-center justify-center">
              {activeFiltersCount}
            </span>
          )}
        </button>
      </div>

      {/* Active Filter Pills (shown on Transfers tab ONLY when a filter is applied) */}
      {activeSection === 'list' && activeFiltersCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-0.5">
          {searchQuery.trim() && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-900 border border-indigo-200 text-[11px] font-bold">
              <span>&ldquo;{searchQuery.trim()}&rdquo;</span>
              <button type="button" onClick={() => setSearchQuery('')} aria-label="Clear search">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {dateFilter !== 'all' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-900 border border-indigo-200 text-[11px] font-bold">
              <span>
                {dateFilter === 'this_month'
                  ? isHindi ? 'इस महीने' : 'This Month'
                  : `${formatShortDateDDMMYY(customStart)} - ${formatShortDateDDMMYY(customEnd)}`}
              </span>
              <button type="button" onClick={() => setDateFilter('all')} aria-label="Clear date filter">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {selectedMode !== 'all' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px] font-bold">
              <span>{formatTransferModeLabel(selectedMode, isHindi)}</span>
              <button type="button" onClick={() => setSelectedMode('all')} aria-label="Clear mode filter">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {selectedAccount !== 'all' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-900 border border-indigo-200 text-[11px] font-bold">
              <Landmark className="w-3 h-3 text-indigo-600" />
              <span>{selectedAccount}</span>
              <button type="button" onClick={() => setSelectedAccount('all')} aria-label="Clear account filter">
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          <button
            type="button"
            onClick={resetAllFilters}
            className="text-[11px] font-bold text-slate-500 hover:text-rose-600 px-1.5 py-0.5 ml-auto"
          >
            {isHindi ? 'सभी हटाएं' : 'Clear all'}
          </button>
        </div>
      )}

      {/* 3B. Dedicated Filters Tab */}
      {activeSection === 'filters' ? (
        <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-xs space-y-5">
          {/* Search */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              {isHindi ? 'खोजें (Search)' : 'Search'}
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isHindi ? 'खाता, UTR या नोट खोजें...' : 'Search account, UTR, or notes...'}
                className="w-full pl-10 pr-9 py-2.5 bg-slate-50 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-semibold text-slate-900 outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Date Range */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              {isHindi ? 'तारीख (Date Range)' : 'Date Range'}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { id: 'all', labelEn: 'All', labelHi: 'सभी' },
                { id: 'this_month', labelEn: 'This Month', labelHi: 'इस महीने' },
                { id: 'custom', labelEn: 'Custom', labelHi: 'तारीख चुनें' },
              ] as { id: DateFilter; labelEn: string; labelHi: string }[]).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setDateFilter(p.id)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-bold border transition-all ${dateFilter === p.id
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                >
                  {isHindi ? p.labelHi : p.labelEn}
                </button>
              ))}
            </div>

            {dateFilter === 'custom' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
                <div className="min-w-0">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {isHindi ? 'से (From)' : 'From'}
                  </label>
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="block w-full min-w-0 max-w-full h-[40px] appearance-none px-3 py-2 bg-indigo-50/60 border border-indigo-200 rounded-xl text-xs font-bold text-slate-800 outline-none"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    {isHindi ? 'तक (To)' : 'To'}
                  </label>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="block w-full min-w-0 max-w-full h-[40px] appearance-none px-3 py-2 bg-indigo-50/60 border border-indigo-200 rounded-xl text-xs font-bold text-slate-800 outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Transfer Mode */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              {isHindi ? 'माध्यम (Transfer Mode)' : 'Transfer Mode'}
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {([
                { id: 'all' as const, labelEn: 'All', labelHi: 'सभी' },
                { id: 'bank_transfer' as const, labelEn: 'Bank', labelHi: 'बैंक' },
                { id: 'upi' as const, labelEn: 'UPI', labelHi: 'UPI' },
                { id: 'cheque' as const, labelEn: 'Cheque', labelHi: 'चेक' },
              ]).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedMode(m.id)}
                  className={`py-2.5 px-1.5 rounded-xl text-xs font-bold border transition-all ${selectedMode === m.id
                    ? m.id === 'upi'
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                      : m.id === 'cheque'
                      ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                      : 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                >
                  {isHindi ? m.labelHi : m.labelEn}
                </button>
              ))}
            </div>
          </div>

          {/* Recipient Account */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              {isHindi ? 'खाता (Account)' : 'Account'}
            </label>
            <select
              value={selectedAccount}
              onChange={(e) => setSelectedAccount(e.target.value)}
              className="w-full h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-bold text-slate-800 outline-none"
            >
              <option value="all">{isHindi ? 'सभी खाते (All Accounts)' : 'All Accounts'}</option>
              {allAccountNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={resetAllFilters}
              className="py-3 px-4 rounded-2xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{isHindi ? 'रीसेट' : 'Reset'}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('list')}
              className="flex-1 py-3 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-md shadow-indigo-600/20 active:scale-98 transition-all"
            >
              {isHindi
                ? `परिणाम देखें (${filteredTransfers.length})`
                : `Show Results (${filteredTransfers.length})`}
            </button>
          </div>
        </div>
      ) : (
        /* 3C. Transfer List Grouped by Date */
        <div className="space-y-3">
          {groupedTransfers.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-500 flex items-center justify-center mx-auto mb-3">
                <ArrowLeftRight className="w-6 h-6" />
              </div>
              <p className="text-sm font-bold text-slate-800">
                {isHindi ? 'कोई बैंक ट्रांसफर नहीं मिला' : 'No bank transfers yet'}
              </p>
              <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">
                {isHindi
                  ? 'यहाँ दर्ज किए गए बैंक-टू-बैंक ट्रांसफर आपके मासिक खर्च या बहीखाते में नहीं जुड़ेंगे।'
                  : 'Transfers recorded here stay completely separate from your expenses, ledger, and monthly reports.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditingTransfer(null);
                  setIsTransferModalOpen(true);
                }}
                className="mt-4 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
              >
                <Plus className="w-4 h-4" />
                <span>{isHindi ? 'पहला ट्रांसफर जोड़ें' : 'Add First Transfer'}</span>
              </button>
            </div>
          ) : (
            groupedTransfers.map((group) => (
              <div key={group.date} className="space-y-2">
                <div className="sticky top-[64px] z-10 py-1.5 px-3.5 bg-indigo-50/95 backdrop-blur-md rounded-xl border border-indigo-100 flex items-center justify-between text-xs font-bold text-indigo-950">
                  <span>
                    {group.label}{' '}
                    <span className="text-[10px] text-indigo-600 font-semibold">
                      ({group.items.length})
                    </span>
                  </span>
                  <span className="font-black tracking-tight">{formatINR(group.totalPaise)}</span>
                </div>

                <div className="space-y-2">
                  {group.items.map((trf) => {
                    const hasPurpose = Boolean(trf.notes?.trim());
                    return (
                      <div
                        key={trf.clientUuid}
                        onClick={() => {
                          setSelectedTransfer(trf);
                          setConfirmDelete(false);
                        }}
                        className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/90 hover:border-indigo-300 shadow-sm hover:shadow-md transition-all cursor-pointer flex items-center justify-between gap-3 active:scale-[0.99]"
                      >
                        {trf.hasReceipt ? (
                          <ReceiptThumbnail
                            kind="transfer"
                            clientUuid={trf.clientUuid}
                            hasReceipt={trf.hasReceipt}
                            inlineFallback={trf.receiptDataUrl}
                            onZoom={(url) => {
                              setZoomImageUrl(url);
                              setIsZoomed(false);
                            }}
                            className="w-11 h-11 rounded-xl overflow-hidden border border-indigo-200 flex-shrink-0 bg-slate-100"
                          />
                        ) : null}

                        {/* Left: Purpose (or account name fallback) & Date • Mode */}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-bold text-slate-900 truncate">
                            {hasPurpose ? trf.notes : trf.toAccountName}
                          </p>
                          <p className="text-xs text-slate-500 mt-1 truncate">
                            <span>{formatDateIST(trf.transferDate, language)}</span>
                            <span> • </span>
                            <span className="uppercase">
                              {formatTransferModeLabel(trf.transferMode, isHindi)}
                            </span>
                          </p>
                        </div>

                        {/* Right: Amount & Recipient Account/Name */}
                        <div className="text-right flex-shrink-0 max-w-[42%]">
                          <div className="flex items-center justify-end gap-1.5">
                            <p className="text-base font-black text-slate-900 tracking-tight">
                              {formatINR(trf.amountPaise)}
                            </p>
                            {trf.syncStatus !== 'synced' && (
                              <span
                                className={`inline-block w-2 h-2 rounded-full flex-shrink-0 ${
                                  trf.syncStatus === 'failed'
                                    ? 'bg-rose-500'
                                    : 'bg-amber-400 animate-pulse'
                                }`}
                                title={trf.syncStatus}
                              />
                            )}
                          </div>
                          {hasPurpose && (
                            <p className="text-[11px] text-slate-500 mt-1 truncate">
                              {trf.toAccountName}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}

        </>
      )}

      {/* Transfer Create / Edit Modal (kept mounted across all sections so center + always works) */}
      <BankTransferModal
        isOpen={isTransferModalOpen}
        onClose={() => {
          setIsTransferModalOpen(false);
          setEditingTransfer(null);
        }}
        onSaved={() => {
          setActiveSection('list');
        }}
        accounts={accounts}
        editingTransfer={editingTransfer}
      />

      {/* Transfer Details Modal */}
      {selectedTransfer &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150">
            <div className="fixed inset-0" onClick={() => setSelectedTransfer(null)} />
            <div className="relative z-10 w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
              <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white px-5 py-4 flex items-center justify-between">
                <h3 className="font-bold text-base">
                  {isHindi ? 'ट्रांसफर विवरण' : 'Transfer Details'}
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedTransfer(null)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-slate-300"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 pb-[max(2rem,calc(env(safe-area-inset-bottom)+1.25rem))] sm:pb-5 overflow-y-auto space-y-4">
                <div className="text-center p-4 rounded-2xl bg-indigo-50 border border-indigo-100">
                  <p className="text-3xl font-black text-indigo-950">
                    {formatINR(selectedTransfer.amountPaise, selectedTransfer.amountPaise % 100 !== 0)}
                  </p>
                  {selectedTransfer.notes?.trim() ? (
                    <>
                      <p className="text-sm font-bold text-slate-900 mt-2">
                        {selectedTransfer.notes}
                      </p>
                      <p className="text-xs font-semibold text-indigo-700 mt-0.5">
                        {selectedTransfer.toAccountName}
                      </p>
                    </>
                  ) : (
                    <p className="text-sm font-bold text-indigo-900 mt-2">
                      {selectedTransfer.toAccountName}
                    </p>
                  )}
                </div>

                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between py-2 border-b border-slate-100">
                    <span className="text-slate-500 font-semibold">{isHindi ? 'माध्यम' : 'Mode'}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-black uppercase ${
                        selectedTransfer.transferMode === 'upi'
                          ? 'bg-emerald-100 text-emerald-800'
                          : selectedTransfer.transferMode === 'cheque'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-indigo-100 text-indigo-800'
                      }`}
                    >
                      {formatTransferModeLabel(selectedTransfer.transferMode, isHindi)}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-100">
                    <span className="text-slate-500 font-semibold">{isHindi ? 'तारीख' : 'Date'}</span>
                    <span className="font-bold text-slate-900">
                      {formatShortDateDDMMYY(selectedTransfer.transferDate)}
                    </span>
                  </div>
                  {selectedTransfer.referenceNo && (
                    <div className="flex justify-between py-2 border-b border-slate-100">
                      <span className="text-slate-500 font-semibold">UTR / Ref No.</span>
                      <span className="font-bold text-slate-900 break-all text-right max-w-[60%]">
                        {selectedTransfer.referenceNo}
                      </span>
                    </div>
                  )}
                  {selectedTransfer.notes && (
                    <div className="flex justify-between gap-4 py-2 border-b border-slate-100">
                      <span className="text-slate-500 font-semibold">{isHindi ? 'नोट' : 'Notes'}</span>
                      <span className="font-semibold text-slate-800 text-right">
                        {selectedTransfer.notes}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between py-2 border-b border-slate-100">
                    <span className="text-slate-500 font-semibold">{isHindi ? 'दर्जकर्ता' : 'Recorded By'}</span>
                    <span className="font-bold text-slate-900">
                      {selectedTransfer.recordedByName || 'Manu Shukla'}
                    </span>
                  </div>
                </div>

                {selectedTransfer.hasReceipt && selectedTransferReceiptUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setZoomImageUrl(selectedTransferReceiptUrl);
                      setIsZoomed(false);
                    }}
                    className="w-full rounded-2xl overflow-hidden border border-slate-200 relative group"
                  >
                    <img
                      src={selectedTransferReceiptUrl}
                      alt="Transfer Screenshot"
                      className="w-full max-h-56 object-contain bg-slate-50"
                    />
                    <span className="absolute bottom-2 right-2 px-2.5 py-1 rounded-full bg-black/70 text-white text-[10px] font-bold flex items-center gap-1">
                      <ImageIcon className="w-3 h-3" />
                      {isHindi ? 'बड़ा देखें' : 'Tap to zoom'}
                    </span>
                  </button>
                )}

                {confirmDelete ? (
                  <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 space-y-2">
                    <p className="text-xs font-bold text-rose-800 text-center">
                      {isHindi ? 'क्या आप इस ट्रांसफर को हटाना चाहते हैं?' : 'Delete this transfer permanently?'}
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="py-2 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-700"
                      >
                        {isHindi ? 'रद्द करें' : 'Cancel'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTransfer(selectedTransfer)}
                        className="py-2 rounded-xl bg-rose-600 text-white text-xs font-bold"
                      >
                        {isHindi ? 'हाँ, हटाएं' : 'Yes, Delete'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTransfer(selectedTransfer);
                        setSelectedTransfer(null);
                        setIsTransferModalOpen(true);
                      }}
                      className="py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <Edit3 className="w-4 h-4" />
                      <span>{isHindi ? 'संपादित करें' : 'Edit'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>{isHindi ? 'हटाएं' : 'Delete'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Fullscreen Screenshot Zoom Viewer */}
      {zoomImageUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] bg-black/95 flex flex-col items-center justify-center p-4"
            onClick={() => setZoomImageUrl(null)}
          >
            <div className="absolute top-4 right-4 flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsZoomed((z) => !z);
                }}
                className="p-2.5 rounded-full bg-white/15 text-white hover:bg-white/25"
              >
                {isZoomed ? <ZoomOut className="w-5 h-5" /> : <ZoomIn className="w-5 h-5" />}
              </button>
              <button
                type="button"
                onClick={() => setZoomImageUrl(null)}
                className="p-2.5 rounded-full bg-white/15 text-white hover:bg-white/25"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <img
              src={zoomImageUrl}
              alt="Transfer Receipt"
              onClick={(e) => {
                e.stopPropagation();
                setIsZoomed((z) => !z);
              }}
              className={`max-w-full max-h-[85vh] object-contain rounded-xl transition-transform duration-200 ${isZoomed ? 'scale-150 cursor-zoom-out' : 'scale-100 cursor-zoom-in'
                }`}
            />
          </div>,
          document.body
        )}
    </div>
  );
}
