'use client';

import React, { useState, useMemo } from 'react';
import { useApp } from '@/context/AppContext';
import { BankAccount, BankTransfer } from '@/types';
import { db } from '@/lib/db';
import { formatINR } from '@/lib/constants';
import { deleteRemoteBankAccount, broadcastTransferChange } from '@/lib/transferSyncEngine';
import { Landmark, Plus, Edit3, Trash2, Check, ChevronRight } from 'lucide-react';

interface BankAccountsPageProps {
  accounts: BankAccount[];
  transfers: BankTransfer[];
  onViewAccountTransfers: (accountName: string) => void;
}

export default function BankAccountsPage({
  accounts,
  transfers,
  onViewAccountTransfers,
}: BankAccountsPageProps) {
  const { language, currentUser, triggerTransferSync, showToast } = useApp();
  const isHindi = language === 'hi';

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountLast4, setAccountLast4] = useState('');
  const [upiId, setUpiId] = useState('');
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [confirmDeleteUuid, setConfirmDeleteUuid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Per-account lifetime totals (from active transfers only)
  const totalsByAccount = useMemo(() => {
    const map = new Map<string, { totalPaise: number; count: number }>();
    for (const t of transfers) {
      if (t.status === 'voided') continue;
      const key = (t.toAccountName || '').trim().toLowerCase();
      if (!key) continue;
      const prev = map.get(key) || { totalPaise: 0, count: 0 };
      prev.totalPaise += t.amountPaise;
      prev.count += 1;
      map.set(key, prev);
    }
    return map;
  }, [transfers]);

  const resetForm = () => {
    setName('');
    setBankName('');
    setAccountLast4('');
    setUpiId('');
    setEditingUuid(null);
    setError(null);
    setIsFormOpen(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(isHindi ? 'कृपया खाते का नाम दर्ज करें।' : 'Please enter an account name.');
      return;
    }

    const duplicate = accounts.find(
      (a) =>
        a.isActive &&
        a.clientUuid !== editingUuid &&
        a.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicate) {
      setError(isHindi ? 'यह खाता नाम पहले से मौजूद है।' : 'An account with this name already exists.');
      return;
    }

    const cleanLast4 = accountLast4.replace(/\D/g, '').slice(-4) || undefined;
    setIsSaving(true);
    setError(null);

    try {
      if (editingUuid) {
        await db.bankAccounts.update(editingUuid, {
          name: trimmedName,
          bankName: bankName.trim() || undefined,
          accountLast4: cleanLast4,
          upiId: upiId.trim() || undefined,
          updatedAt: new Date().toISOString(),
          syncStatus: 'pending',
        });
        showToast(isHindi ? '✓ खाता अपडेट हो गया' : '✓ Bank account updated');
      } else {
        const newAccount: BankAccount = {
          clientUuid: crypto.randomUUID(),
          name: trimmedName,
          bankName: bankName.trim() || undefined,
          accountLast4: cleanLast4,
          upiId: upiId.trim() || undefined,
          isActive: true,
          createdByUserId: currentUser.id,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          syncStatus: 'pending',
        };
        await db.bankAccounts.add(newAccount);
        showToast(isHindi ? '✓ नया बैंक खाता जुड़ गया' : '✓ Bank account added');
      }

      broadcastTransferChange();
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        triggerTransferSync();
      }
      resetForm();
    } catch (err) {
      console.error('Failed to save bank account:', err);
      setError(isHindi ? 'सेव करने में समस्या हुई।' : 'Failed to save account.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleEdit = (acc: BankAccount) => {
    setEditingUuid(acc.clientUuid);
    setName(acc.name);
    setBankName(acc.bankName || '');
    setAccountLast4(acc.accountLast4 || '');
    setUpiId(acc.upiId || '');
    setError(null);
    setConfirmDeleteUuid(null);
    setIsFormOpen(true);
  };

  const handleDelete = async (acc: BankAccount) => {
    try {
      // Mark inactive & pending first so flaky networks retry deletion cleanly
      await db.bankAccounts.update(acc.clientUuid, {
        isActive: false,
        syncStatus: 'pending',
      });
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const deletedRemote = await deleteRemoteBankAccount(acc.clientUuid);
        if (deletedRemote) {
          await db.bankAccounts.delete(acc.clientUuid);
        }
      }
      broadcastTransferChange();
      if (editingUuid === acc.clientUuid) resetForm();
      setConfirmDeleteUuid(null);
      showToast(isHindi ? 'खाता सूची से हटा दिया गया' : 'Account removed from list');
    } catch (err) {
      console.error('Failed to delete account:', err);
    }
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Indigo Accounts Hero Card + Full Add Button */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-5 shadow-lg border border-indigo-800/40 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center flex-shrink-0">
            <Landmark className="w-5 h-5 text-indigo-300" />
          </div>
          <div>
            <h3 className="text-lg font-black leading-tight text-white">
              {isHindi ? 'बैंक खाते' : 'Saved Bank Accounts'}
            </h3>
            <p className="text-xs text-indigo-200/80 font-medium mt-0.5">
              {accounts.length}{' '}
              {isHindi
                ? 'सेव किए गए खाते'
                : accounts.length === 1
                ? 'saved account'
                : 'saved accounts'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (isFormOpen && !editingUuid) {
              resetForm();
            } else {
              setEditingUuid(null);
              setName('');
              setBankName('');
              setAccountLast4('');
              setUpiId('');
              setError(null);
              setIsFormOpen(true);
            }
          }}
          className="w-full py-3 px-4 rounded-2xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-md active:scale-98 transition-all"
        >
          <Plus className="w-4 h-4 stroke-[3px]" />
          <span>{isHindi ? 'नया बैंक खाता जोड़ें' : 'Add Bank Account'}</span>
        </button>
      </div>

      {/* Inline Add / Edit Form */}
      {isFormOpen && (
        <form
          onSubmit={handleSave}
          className="p-4 rounded-2xl bg-white border-2 border-indigo-200 shadow-sm space-y-3 animate-in fade-in slide-in-from-top-2 duration-150"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
              {editingUuid
                ? isHindi ? 'खाता संपादित करें' : 'Edit Account'
                : isHindi ? 'नया खाता जोड़ें' : 'New Account'}
            </span>
            <button
              type="button"
              onClick={resetForm}
              className="text-xs font-bold text-slate-500 hover:text-slate-700"
            >
              {isHindi ? 'रद्द करें' : 'Cancel'}
            </button>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              {isHindi ? 'खाते का नाम *' : 'Account Label *'}
            </label>
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isHindi ? 'उदा: Engineer Account, SBI Savings' : 'e.g. Engineer Account, SBI Savings'}
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-semibold text-slate-900 outline-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {isHindi ? 'बैंक नाम (वैकल्पिक)' : 'Bank Name (optional)'}
              </label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="HDFC, SBI, ICICI..."
                className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-semibold text-slate-900 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {isHindi ? 'अंतिम 4 अंक' : 'Last 4'}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={accountLast4}
                onChange={(e) => setAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="4821"
                className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-bold text-slate-900 outline-none text-center tracking-widest"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              {isHindi ? 'UPI ID (वैकल्पिक)' : 'UPI ID (optional)'}
            </label>
            <input
              type="text"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="name@okaxis, 9876543210@ybl..."
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-semibold text-slate-900 outline-none"
            />
          </div>

          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}

          <button
            type="submit"
            disabled={isSaving}
            className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm flex items-center justify-center gap-1.5 shadow-sm active:scale-98 transition-all disabled:opacity-60"
          >
            {editingUuid ? <Check className="w-4 h-4 stroke-[2.5px]" /> : <Plus className="w-4 h-4 stroke-[2.5px]" />}
            <span>
              {editingUuid
                ? isHindi ? 'बदलाव सेव करें' : 'Save Changes'
                : isHindi ? 'खाता सेव करें' : 'Save Account'}
            </span>
          </button>
        </form>
      )}

      {/* Full Accounts List */}
      <div className="space-y-2.5">
        {accounts.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-500 flex items-center justify-center mx-auto mb-3">
              <Landmark className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-slate-800">
              {isHindi ? 'अभी कोई बैंक खाता नहीं जोड़ा गया है' : 'No bank accounts saved yet'}
            </p>
            <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">
              {isHindi
                ? 'ऊपर दिए गए बटन से बैंक खाते जोड़ें ताकि ट्रांसफर दर्ज करते समय उन्हें आसानी से चुना जा सके।'
                : 'Add accounts using the button above so you can select them quickly when recording transfers.'}
            </p>
          </div>
        ) : (
          accounts.map((acc) => {
            const stats = totalsByAccount.get(acc.name.trim().toLowerCase());
            const isConfirming = confirmDeleteUuid === acc.clientUuid;

            return (
              <div
                key={acc.clientUuid}
                className="p-4 rounded-2xl border border-slate-200 bg-white shadow-xs space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onViewAccountTransfers(acc.name)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left group"
                  >
                    <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center flex-shrink-0">
                      <Landmark className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-extrabold text-slate-900 truncate group-hover:text-indigo-700 transition-colors">
                        {acc.name}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {[acc.bankName, acc.accountLast4 ? `•••• ${acc.accountLast4}` : '', acc.upiId]
                          .filter(Boolean)
                          .join(' • ') || (isHindi ? 'बैंक खाता' : 'Bank Account')}
                      </p>
                    </div>
                  </button>

                  {isConfirming ? (
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDelete(acc)}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-[11px] font-bold"
                      >
                        {isHindi ? 'हटाएं' : 'Remove'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteUuid(null)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-bold"
                      >
                        {isHindi ? 'नहीं' : 'No'}
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => handleEdit(acc)}
                        className="p-2 rounded-xl hover:bg-indigo-50 text-slate-500 hover:text-indigo-700 transition-colors"
                        aria-label="Edit account"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteUuid(acc.clientUuid)}
                        className="p-2 rounded-xl hover:bg-rose-50 text-slate-500 hover:text-rose-600 transition-colors"
                        aria-label="Delete account"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Account Lifetime Transfer Summary Row */}
                <button
                  type="button"
                  onClick={() => onViewAccountTransfers(acc.name)}
                  className="w-full pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs hover:text-indigo-700 transition-colors"
                >
                  <span className="text-slate-500 font-semibold">
                    {stats ? (
                      <>
                        {stats.count}{' '}
                        {isHindi ? 'ट्रांसफर' : stats.count === 1 ? 'transfer' : 'transfers'}
                      </>
                    ) : isHindi ? (
                      'अभी कोई ट्रांसफर नहीं'
                    ) : (
                      'No transfers yet'
                    )}
                  </span>
                  <span className="flex items-center gap-1 font-black text-indigo-950">
                    <span>{formatINR(stats?.totalPaise || 0)}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  </span>
                </button>
              </div>
            );
          })
        )}

        <p className="text-[11px] text-slate-400 px-1 pt-1">
          {isHindi
            ? 'नोट: किसी खाते को सूची से हटाने पर पुराने ट्रांसफर रिकॉर्ड सुरक्षित रहते हैं।'
            : 'Note: Removing an account keeps all previous transfer records intact.'}
        </p>
      </div>
    </div>
  );
}
