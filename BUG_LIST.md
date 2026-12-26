# Bug List — Soul Dive Expense Tracker

Open bugs tracked for future fixes.

---

## BUG-001 — Auto-heal date logic overwrites backdated expenses and flips them to `Local`
- **Status:** Open
- **Severity:** High (can silently overwrite real `payment_date` in Supabase)
- **Found:** 2026-12-27
- **Location:** `src/lib/db.ts` (lines 93–108, inside `initializeLocalDatabase()`)

### Problem
On every app startup, `initializeLocalDatabase()` checks:
```ts
const istDateOfCreation = new Date(expense.deviceCreatedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
if (istDateOfCreation > expense.paymentDate) {
  const diffHours = (Date.now() - new Date(expense.deviceCreatedAt).getTime()) / (1000 * 60 * 60);
  if (diffHours < 12) {
    expense.paymentDate = istDateOfCreation;
    if (expense.syncStatus === 'synced') expense.syncStatus = 'pending';
    changed = true;
  }
}
```
It was meant for early-morning (00:00–05:30 AM IST) UTC-date bugs, but it does **not** check the creation hour. Any expense entered during the day that was intentionally backdated to yesterday gets modified whenever the app opens within 12 hours:
1. Local `paymentDate` is shifted forward by 1 day (e.g., `25 Dec 2026` → `26 Dec 2026`).
2. Local `syncStatus` is flipped from `'synced'` → `'pending'`, causing `LedgerView.tsx` to show the yellow **`● Local`** badge even on already-synced expenses added from another device.
3. If the phone uploads that `'pending'` record, it can overwrite the real backdated `payment_date` in Supabase.

### Verified Example
- `client_uuid`: `334a24bf-1562-40dc-a123-25615b05b78d`
- Description: `लेंटर लेबर नस्ता खाना` (`₹450`, `Manu Shukla`, `verified`)
- Supabase `payment_date`: `2026-12-25`
- `device_created_at`: `2026-12-26 09:34:07 UTC` (`3:04 PM IST`, 26 Dec 2026)
- App opened at `2:03 AM IST` on 27 Dec (`~11h` later, `< 12h`), flipping the card locally to `26 Dec 2026` and `● Local`.

### Planned Fix
- Remove lines 93–108 from `src/lib/db.ts` (since `getTodayIST()` is already used across expense creation forms).
- Verify whether any existing record in Supabase had its `payment_date` overwritten before fixing (at the time of logging, `334a24bf-1562-40dc-a123-25615b05b78d` was still `2026-12-25` in Supabase).

---

## BUG-002 — Header `[✓ Synced]` badge ignores `syncingCount` and `failedCount`, and stuck `'syncing'` rows are never retried
- **Status:** Open
- **Severity:** Medium (misleading sync indicator / stuck local rows after mid-upload kill)
- **Found:** 2026-12-27
- **Locations:**
  - `src/components/Header.tsx` (line 122)
  - `src/lib/syncEngine.ts` (`runExpenseSyncPass` query filter)

### Problem
1. `Header.tsx` only checks `syncStats.pendingCount > 0`. If an expense is in `syncStatus === 'syncing'` or `'failed'`, the header still shows green **`[✓ Synced]`** while `LedgerView.tsx` shows **`● Local`** or **`Failed`**.
2. `runExpenseSyncPass()` only retries rows where `syncStatus === 'pending' || syncStatus === 'failed'`. If the app/tab is closed or reloaded mid-upload while a row is `'syncing'`, it stays stuck in `'syncing'` forever and is never retried or refreshed from remote pulls.

### Planned Fix
- Update `Header.tsx` to check `syncStats.pendingCount + syncStats.syncingCount > 0` and surface a distinct indicator when `syncStats.failedCount > 0`.
- On startup (inside `initializeLocalDatabase()` or before the first sync pass when no sync lock is held), reset any stale `'syncing'` rows back to `'pending'` so interrupted uploads recover automatically.
