'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/context/AppContext';
import { BankAccount, BankTransfer } from '@/types';
import { db } from '@/lib/db';
import { getTodayIST } from '@/lib/constants';
import { compressImage } from '@/lib/syncEngine';
import { broadcastTransferChange } from '@/lib/transferSyncEngine';
import { formatBankAccountLabel, validateBankTransferInput } from '@/lib/bankTransferUtils';
import BankAccountsModal from '@/components/BankAccountsModal';
import { X, ArrowLeftRight, Plus, Camera, Trash2, Check, Loader2 } from 'lucide-react';

interface BankTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: BankAccount[];
  editingTransfer?: BankTransfer | null;
}

export default function BankTransferModal({
  isOpen,
  onClose,
  accounts,
  editingTransfer,
}: BankTransferModalProps) {
  const { language, currentUser, triggerTransferSync, showToast } = useApp();
  const isHindi = language === 'hi';

  const [mounted, setMounted] = useState(false);
  const [amountRupees, setAmountRupees] = useState('');
  const [fromAccountName, setFromAccountName] = useState('');
  const [toAccountName, setToAccountName] = useState('');
  const [transferDate, setTransferDate] = useState(getTodayIST());
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Quick inline account creation modal
  const [isAccountsModalOpen, setIsAccountsModalOpen] = useState(false);
  const [pendingAccountTarget, setPendingAccountTarget] = useState<'from' | 'to' | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (editingTransfer) {
      setAmountRupees((editingTransfer.amountPaise / 100).toString());
      setFromAccountName(editingTransfer.fromAccountName || '');
      setToAccountName(editingTransfer.toAccountName || '');
      setTransferDate(editingTransfer.transferDate || getTodayIST());
      setReferenceNo(editingTransfer.referenceNo || '');
      setNotes(editingTransfer.notes || '');
      setReceiptPreview(editingTransfer.receiptDataUrl || null);
    } else {
      setAmountRupees('');
      setFromAccountName(accounts[0]?.name || '');
      setToAccountName(accounts[1]?.name || '');
      setTransferDate(getTodayIST());
      setReferenceNo('');
      setNotes('');
      setReceiptPreview(null);
    }
  }, [isOpen, editingTransfer]);

  // Keep options inclusive of historical names even if a saved account was later deleted
  const fromOptions = useMemo(() => {
    const list = accounts.map((a) => ({
      value: a.name,
      label: formatBankAccountLabel(a),
    }));
    if (fromAccountName && !list.some((o) => o.value.toLowerCase() === fromAccountName.toLowerCase())) {
      list.unshift({ value: fromAccountName, label: fromAccountName });
    }
    return list;
  }, [accounts, fromAccountName]);

  const toOptions = useMemo(() => {
    const list = accounts.map((a) => ({
      value: a.name,
      label: formatBankAccountLabel(a),
    }));
    if (toAccountName && !list.some((o) => o.value.toLowerCase() === toAccountName.toLowerCase())) {
      list.unshift({ value: toAccountName, label: toAccountName });
    }
    return list;
  }, [accounts, toAccountName]);

  if (!isOpen || !mounted) return null;

  const handleSwapAccounts = () => {
    const prevFrom = fromAccountName;
    setFromAccountName(toAccountName);
    setToAccountName(prevFrom);
    setError(null);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setIsCompressing(true);
      const { dataUrl } = await compressImage(file);
      setReceiptPreview(dataUrl);
    } catch (err) {
      console.error('Screenshot compression failed:', err);
      setError(isHindi ? 'फोटो प्रोसेस करने में समस्या हुई।' : 'Failed to process screenshot.');
    } finally {
      setIsCompressing(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateBankTransferInput({
      amountRupees,
      fromAccountName,
      toAccountName,
      transferDate,
    });

    if (!validation.valid) {
      setError(isHindi ? validation.errorHi : validation.errorEn);
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      const fromAccountObj = accounts.find(
        (a) => a.name.toLowerCase() === fromAccountName.trim().toLowerCase()
      );
      const toAccountObj = accounts.find(
        (a) => a.name.toLowerCase() === toAccountName.trim().toLowerCase()
      );

      if (editingTransfer) {
        await db.bankTransfers.update(editingTransfer.clientUuid, {
          amountPaise: validation.amountPaise,
          fromAccountId: fromAccountObj?.clientUuid || editingTransfer.fromAccountId,
          fromAccountName: fromAccountName.trim(),
          toAccountId: toAccountObj?.clientUuid || editingTransfer.toAccountId,
          toAccountName: toAccountName.trim(),
          transferDate,
          referenceNo: referenceNo.trim() || undefined,
          notes: notes.trim() || undefined,
          hasReceipt: Boolean(receiptPreview),
          receiptDataUrl: receiptPreview || undefined,
          syncStatus: 'pending',
        });
        showToast(isHindi ? '✓ ट्रांसफर अपडेट हो गया' : '✓ Transfer updated');
      } else {
        const newTransfer: BankTransfer = {
          clientUuid: crypto.randomUUID(),
          amountPaise: validation.amountPaise,
          currency: 'INR',
          fromAccountId: fromAccountObj?.clientUuid,
          fromAccountName: fromAccountName.trim(),
          toAccountId: toAccountObj?.clientUuid,
          toAccountName: toAccountName.trim(),
          transferDate,
          transferTime: new Date().toLocaleTimeString('en-US', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }),
          referenceNo: referenceNo.trim() || undefined,
          notes: notes.trim() || undefined,
          status: 'active',
          recordedByUserId: currentUser.id,
          recordedByName: currentUser.fullName,
          deviceCreatedAt: new Date().toISOString(),
          syncStatus: 'pending',
          hasReceipt: Boolean(receiptPreview),
          receiptDataUrl: receiptPreview || undefined,
        };
        await db.bankTransfers.add(newTransfer);
        showToast(isHindi ? '✓ बैंक ट्रांसफर दर्ज हो गया' : '✓ Bank transfer recorded');
      }

      broadcastTransferChange();
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        triggerTransferSync();
      }
      onClose();
    } catch (err) {
      console.error('Failed to save bank transfer:', err);
      setError(isHindi ? 'सेव करने में समस्या हुई।' : 'Failed to save transfer.');
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <>
      <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150">
        <div className="fixed inset-0" onClick={onClose} />

        <div className="relative z-10 w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] border border-slate-200 animate-in slide-in-from-bottom-6 sm:slide-in-from-bottom-2 duration-150">
          {/* Header */}
          <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white px-5 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
                <ArrowLeftRight className="w-5 h-5 text-indigo-300" />
              </div>
              <div>
                <h3 className="font-bold text-base leading-tight">
                  {editingTransfer
                    ? isHindi ? 'ट्रांसफर संपादित करें' : 'Edit Bank Transfer'
                    : isHindi ? 'नया बैंक ट्रांसफर' : 'New Bank Transfer'}
                </h3>
                <p className="text-[11px] text-indigo-200/80">
                  {isHindi ? 'खर्च रिपोर्ट में शामिल नहीं होगा' : 'Excluded from expenses & reports'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-white/10 text-slate-300 hover:text-white transition-colors"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Form */}
          <form
            onSubmit={handleSave}
            className="p-5 pb-[max(2.25rem,calc(env(safe-area-inset-bottom)+1.25rem))] sm:pb-5 overflow-y-auto flex-1 space-y-4"
          >
            {/* Amount */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                {isHindi ? 'रकम (रुपये में) *' : 'Amount (INR) *'}
              </label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-4 flex items-center text-2xl font-black text-indigo-600 pointer-events-none">
                  ₹
                </span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  required
                  autoFocus={!editingTransfer}
                  placeholder="0"
                  value={amountRupees}
                  onChange={(e) => setAmountRupees(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-slate-50 border-2 border-slate-200 focus:border-indigo-500 focus:bg-white rounded-2xl text-2xl font-black text-slate-900 tracking-tight outline-none transition-colors"
                />
              </div>

              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                {[1000, 5000, 10000, 50000].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      const current = parseFloat(amountRupees) || 0;
                      setAmountRupees((current + chip).toString());
                    }}
                    className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-900 rounded-xl text-xs font-bold transition-all active:scale-95"
                  >
                    +₹{chip.toLocaleString('en-IN')}
                  </button>
                ))}
                {amountRupees && (
                  <button
                    type="button"
                    onClick={() => setAmountRupees('')}
                    className="px-2 py-1 text-[11px] font-bold text-slate-400 hover:text-rose-600 ml-auto"
                  >
                    {isHindi ? 'साफ करें' : 'Clear'}
                  </button>
                )}
              </div>
            </div>

            {/* Accounts Block: From -> Swap -> To */}
            <div className="p-3.5 rounded-2xl bg-indigo-50/50 border border-indigo-100 space-y-2.5">
              {/* FROM */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    {isHindi ? 'किस खाते से (From) *' : 'From Account *'}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingAccountTarget('from');
                      setIsAccountsModalOpen(true);
                    }}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isHindi ? 'नया खाता' : 'Add'}</span>
                  </button>
                </div>
                {fromOptions.length > 0 ? (
                  <select
                    required
                    value={fromAccountName}
                    onChange={(e) => setFromAccountName(e.target.value)}
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-sm font-bold text-slate-900 outline-none"
                  >
                    <option value="">{isHindi ? '— खाता चुनें —' : '— Select Account —'}</option>
                    {fromOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={fromAccountName}
                    onChange={(e) => setFromAccountName(e.target.value)}
                    placeholder={isHindi ? 'उदा: HDFC Current' : 'e.g. HDFC Current'}
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-sm font-semibold text-slate-900 outline-none"
                  />
                )}
              </div>

              {/* Swap button */}
              <div className="flex items-center justify-center -my-1">
                <button
                  type="button"
                  onClick={handleSwapAccounts}
                  className="px-3 py-1 rounded-full bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 text-[11px] font-bold flex items-center gap-1 shadow-xs active:scale-95 transition-all"
                  title="Swap accounts"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>{isHindi ? 'अदला-बदली' : 'Swap'}</span>
                </button>
              </div>

              {/* TO */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    {isHindi ? 'किस खाते में (To) *' : 'To Account *'}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingAccountTarget('to');
                      setIsAccountsModalOpen(true);
                    }}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isHindi ? 'नया खाता' : 'Add'}</span>
                  </button>
                </div>
                {toOptions.length > 0 ? (
                  <select
                    required
                    value={toAccountName}
                    onChange={(e) => setToAccountName(e.target.value)}
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-sm font-bold text-slate-900 outline-none"
                  >
                    <option value="">{isHindi ? '— खाता चुनें —' : '— Select Account —'}</option>
                    {toOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={toAccountName}
                    onChange={(e) => setToAccountName(e.target.value)}
                    placeholder={isHindi ? 'उदा: SBI Savings' : 'e.g. SBI Savings'}
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-sm font-semibold text-slate-900 outline-none"
                  />
                )}
              </div>
            </div>

            {/* Date & UTR (stacked on mobile so iOS date picker never overlaps Ref No.) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isHindi ? 'तारीख *' : 'Transfer Date *'}
                </label>
                <input
                  type="date"
                  required
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  className="block w-full min-w-0 max-w-full h-[42px] appearance-none px-3 py-2 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-bold text-slate-900 outline-none"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isHindi ? 'UTR / रेफरेंस नं.' : 'UTR / Ref No.'}
                </label>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder={isHindi ? 'वैकल्पिक' : 'Optional'}
                  className="block w-full min-w-0 max-w-full h-[42px] px-3 py-2 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-semibold text-slate-900 outline-none"
                />
              </div>
            </div>

            {/* Notes */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {isHindi ? 'नोट / कारण (वैकल्पिक)' : 'Notes (optional)'}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={isHindi ? 'उदा: सेल्फ ट्रांसफर, FD से चालू खाता...' : 'e.g. Self transfer, working capital...'}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-semibold text-slate-900 outline-none"
              />
            </div>

            {/* Screenshot / Receipt */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                {isHindi ? 'स्क्रीनशॉट / रसीद (वैकल्पिक)' : 'Screenshot / Receipt (optional)'}
              </label>
              {receiptPreview ? (
                <div className="flex items-center justify-between gap-3 p-2 bg-slate-50 border border-slate-200 rounded-2xl">
                  <img
                    src={receiptPreview}
                    alt="Transfer Screenshot"
                    className="w-16 h-16 rounded-xl object-cover border border-slate-200"
                  />
                  <div className="flex-1 text-xs text-slate-600 font-semibold">
                    {isHindi ? 'स्क्रीनशॉट संलग्न है' : 'Screenshot attached'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setReceiptPreview(null)}
                    className="p-2 rounded-xl hover:bg-rose-50 text-rose-600"
                    aria-label="Remove screenshot"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <label className="cursor-pointer flex items-center justify-center gap-2 py-3 px-4 rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 text-indigo-700 text-xs font-bold transition-colors">
                  {isCompressing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                  <span>
                    {isCompressing
                      ? isHindi ? 'फोटो छोटी हो रही है...' : 'Compressing...'
                      : isHindi ? 'पेमेंट स्क्रीनशॉट जोड़ें' : 'Upload Payment Screenshot'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </label>
              )}
            </div>

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isSaving || isCompressing}
              className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/20 active:scale-98 transition-all disabled:opacity-60"
            >
              <Check className="w-5 h-5 stroke-[2.5px]" />
              <span>
                {editingTransfer
                  ? isHindi ? 'बदलाव सेव करें' : 'Save Transfer'
                  : isHindi ? 'ट्रांसफर सेव करें' : 'Record Transfer'}
              </span>
            </button>
          </form>
        </div>
      </div>

      {/* Inline Manage / Add Bank Account Modal */}
      <BankAccountsModal
        isOpen={isAccountsModalOpen}
        onClose={() => {
          setIsAccountsModalOpen(false);
          setPendingAccountTarget(null);
        }}
        accounts={accounts}
        onSaved={(newAcc) => {
          if (pendingAccountTarget === 'from') {
            setFromAccountName(newAcc.name);
          } else if (pendingAccountTarget === 'to') {
            setToAccountName(newAcc.name);
          }
          setIsAccountsModalOpen(false);
          setPendingAccountTarget(null);
        }}
      />
    </>,
    document.body
  );
}
