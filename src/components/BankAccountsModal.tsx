'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/context/AppContext';
import { BankAccount } from '@/types';
import { db } from '@/lib/db';
import { deleteRemoteBankAccount, broadcastTransferChange } from '@/lib/transferSyncEngine';
import { X, Landmark, Plus, Trash2, Edit3, Check } from 'lucide-react';

interface BankAccountsModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: BankAccount[];
  onSaved?: (account: BankAccount) => void;
}

export default function BankAccountsModal({
  isOpen,
  onClose,
  accounts,
  onSaved,
}: BankAccountsModalProps) {
  const { language, currentUser, triggerTransferSync, showToast } = useApp();
  const isHindi = language === 'hi';

  const [mounted, setMounted] = useState(false);
  const [name, setName] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountLast4, setAccountLast4] = useState('');
  const [upiId, setUpiId] = useState('');
  const [editingUuid, setEditingUuid] = useState<string | null>(null);
  const [confirmDeleteUuid, setConfirmDeleteUuid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setName('');
      setBankName('');
      setAccountLast4('');
      setUpiId('');
      setEditingUuid(null);
      setConfirmDeleteUuid(null);
      setError(null);
    }
  }, [isOpen]);

  if (!isOpen || !mounted) return null;

  const resetForm = () => {
    setName('');
    setBankName('');
    setAccountLast4('');
    setUpiId('');
    setEditingUuid(null);
    setError(null);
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
        const updated = await db.bankAccounts.get(editingUuid);
        showToast(isHindi ? '✓ खाता अपडेट हो गया' : '✓ Bank account updated');
        if (updated) onSaved?.(updated);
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
        onSaved?.(newAccount);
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

  return createPortal(
    <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150">
      <div className="fixed inset-0" onClick={onClose} />

      <div className="relative z-10 w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] border border-slate-200 animate-in slide-in-from-bottom-6 sm:slide-in-from-bottom-2 duration-150">
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
              <Landmark className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h3 className="font-bold text-base leading-tight">
                {isHindi ? 'बैंक खाते प्रबंधित करें' : 'Manage Bank Accounts'}
              </h3>
              <p className="text-[11px] text-indigo-200/80">
                {isHindi ? 'केवल ट्रांसफर के लिए सेव किए गए खाते' : 'Saved accounts for transfers only'}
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

        <div className="p-5 pb-[max(2rem,calc(env(safe-area-inset-bottom)+1.25rem))] sm:pb-5 overflow-y-auto space-y-5 flex-1">
          {/* Add / Edit Form */}
          <form onSubmit={handleSave} className="p-4 rounded-2xl bg-indigo-50/60 border border-indigo-100 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-indigo-900">
                {editingUuid
                  ? isHindi ? 'खाता संपादित करें' : 'Edit Account'
                  : isHindi ? 'नया खाता जोड़ें' : 'Add New Account'}
              </span>
              {editingUuid && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-700"
                >
                  {isHindi ? 'रद्द करें' : 'Cancel'}
                </button>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                {isHindi ? 'खाते का नाम *' : 'Account Label *'}
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={isHindi ? 'उदा: HDFC Current, SBI Personal' : 'e.g. HDFC Current, SBI Personal'}
                className="w-full px-3.5 py-2.5 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-sm font-semibold text-slate-900 outline-none"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  {isHindi ? 'बैंक नाम (वैकल्पिक)' : 'Bank Name (optional)'}
                </label>
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="HDFC, SBI, ICICI..."
                  className="w-full px-3 py-2 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-xs font-semibold text-slate-900 outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  {isHindi ? 'अंतिम 4 अंक' : 'Last 4'}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={accountLast4}
                  onChange={(e) => setAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4821"
                  className="w-full px-3 py-2 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-xs font-bold text-slate-900 outline-none text-center tracking-widest"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                {isHindi ? 'UPI ID (वैकल्पिक)' : 'UPI ID (optional)'}
              </label>
              <input
                type="text"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="name@okaxis, 9876543210@ybl..."
                className="w-full px-3 py-2 bg-white border border-slate-300 focus:border-indigo-500 rounded-xl text-xs font-semibold text-slate-900 outline-none"
              />
            </div>

            {error && (
              <p className="text-xs font-bold text-rose-600">{error}</p>
            )}

            <button
              type="submit"
              disabled={isSaving}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm active:scale-98 transition-all disabled:opacity-60"
            >
              {editingUuid ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>
                {editingUuid
                  ? isHindi ? 'बदलाव सेव करें' : 'Save Changes'
                  : isHindi ? 'खाता जोड़ें' : 'Add Account'}
              </span>
            </button>
          </form>

          {/* Existing Saved Accounts List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                {isHindi ? `सेव किए गए खाते (${accounts.length})` : `Saved Accounts (${accounts.length})`}
              </h4>
            </div>

            {accounts.length === 0 ? (
              <div className="p-6 text-center rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50">
                <Landmark className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                <p className="text-xs font-semibold text-slate-500">
                  {isHindi ? 'अभी कोई बैंक खाता नहीं जोड़ा गया है।' : 'No bank accounts added yet.'}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {isHindi ? 'ऊपर से अपने बैंक खाते जोड़ें।' : 'Add your accounts above to select them quickly.'}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {accounts.map((acc) => {
                  const isConfirming = confirmDeleteUuid === acc.clientUuid;
                  return (
                    <div
                      key={acc.clientUuid}
                      className="p-3 rounded-2xl border border-slate-200 bg-white flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center flex-shrink-0">
                          <Landmark className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-slate-900 truncate">
                            {acc.name}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {[acc.bankName, acc.accountLast4 ? `•••• ${acc.accountLast4}` : '', acc.upiId]
                              .filter(Boolean)
                              .join(' • ') || (isHindi ? 'बैंक खाता' : 'Bank Account')}
                          </p>
                        </div>
                      </div>

                      {isConfirming ? (
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDelete(acc)}
                            className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold"
                          >
                            {isHindi ? 'हटाएं' : 'Remove'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUuid(null)}
                            className="px-2 py-1 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-bold"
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
                  );
                })}
              </div>
            )}

            <p className="text-[11px] text-slate-400 px-1 pt-1">
              {isHindi
                ? 'नोट: किसी खाते को सूची से हटाने पर पुराने ट्रांसफर रिकॉर्ड सुरक्षित रहते हैं।'
                : 'Note: Removing an account keeps all previous transfer records intact.'}
            </p>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
