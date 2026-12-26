'use client';

import React, { useEffect, useState } from 'react';
import { Receipt } from 'lucide-react';
import {
  getExpenseReceipt,
  saveExpenseReceipt,
  getTransferReceipt,
  saveTransferReceipt,
} from '@/lib/db';
import { fetchExpenseReceipt } from '@/lib/syncEngine';
import { fetchTransferReceipt } from '@/lib/transferSyncEngine';

const inFlightFetches = new Map<string, Promise<string | null>>();

async function loadReceipt(
  kind: 'expense' | 'transfer',
  clientUuid: string,
  hasReceipt: boolean
): Promise<string | null> {
  if (!hasReceipt || !clientUuid) return null;

  const localUrl =
    kind === 'expense'
      ? await getExpenseReceipt(clientUuid)
      : await getTransferReceipt(clientUuid);
  if (localUrl) return localUrl;

  if (typeof window === 'undefined' || !navigator.onLine) return null;

  const key = `${kind}:${clientUuid}`;
  let pending = inFlightFetches.get(key);
  if (!pending) {
    pending = (
      kind === 'expense'
        ? fetchExpenseReceipt(clientUuid)
        : fetchTransferReceipt(clientUuid)
    )
      .then(async (url) => {
        if (url) {
          if (kind === 'expense') {
            await saveExpenseReceipt(clientUuid, url);
          } else {
            await saveTransferReceipt(clientUuid, url);
          }
        }
        return url;
      })
      .finally(() => {
        inFlightFetches.delete(key);
      });
    inFlightFetches.set(key, pending);
  }

  return pending;
}

export function useReceiptUrl(
  kind: 'expense' | 'transfer',
  clientUuid: string | undefined,
  hasReceipt: boolean | undefined,
  inlineFallback?: string | null
): string | null {
  const [url, setUrl] = useState<string | null>(inlineFallback || null);

  useEffect(() => {
    let cancelled = false;
    if (!hasReceipt || !clientUuid) {
      setUrl(null);
      return;
    }
    if (inlineFallback) {
      setUrl(inlineFallback);
      return;
    }

    loadReceipt(kind, clientUuid, true).then((loaded) => {
      if (!cancelled) {
        setUrl(loaded);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [kind, clientUuid, hasReceipt, inlineFallback]);

  return url;
}

interface ReceiptThumbnailProps {
  kind: 'expense' | 'transfer';
  clientUuid: string;
  hasReceipt: boolean;
  inlineFallback?: string | null;
  className?: string;
  imgClassName?: string;
  alt?: string;
  title?: string;
  onZoom?: (url: string) => void;
  fallbackIconClassName?: string;
}

export function ReceiptThumbnail({
  kind,
  clientUuid,
  hasReceipt,
  inlineFallback,
  className = '',
  imgClassName = 'w-full h-full object-cover',
  alt = 'Receipt',
  title,
  onZoom,
  fallbackIconClassName,
}: ReceiptThumbnailProps) {
  const url = useReceiptUrl(kind, clientUuid, hasReceipt, inlineFallback);

  if (!hasReceipt) return null;

  if (!url) {
    return (
      <div className={className} title={title}>
        <div className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-400">
          <Receipt className={fallbackIconClassName || 'w-4 h-4'} />
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={(e) => {
        if (onZoom) {
          e.stopPropagation();
          onZoom(url);
        }
      }}
      className={className}
      title={title}
    >
      <img src={url} alt={alt} className={imgClassName} />
    </div>
  );
}
