# Daily Expenses Register

The **Daily Expenses** register lives alongside **General Expenses** inside the **Expenses** module (`src/views/ExpensesView.tsx` + `src/components/DailyExpensesRegister.tsx`).

## 1. Unified Accounting Architecture (No Double Counting)

- Every saved row from the Daily Expenses Register is stored as a **canonical row** in `public.expenses` (and Demo `state.expenses`) with:
  - `source = 'daily_register'` (legacy and standard entries default to `'general'`)
  - `daily_register_id` pointing to the batch header in `public.daily_expense_registers`
  - `payee_name` (optional free-text payee when no permanent vendor/party is linked)
  - `notes` (optional row note)
- Because saved daily expenses are canonical expense rows, dashboard totals (`rpc_get_dashboard_summary` / `getDashboardSummary`), financial reports (`buildStage4BusinessReport`), and void/audit rules include them **exactly once**.
- The **Reports → Expenses & Purchases** tab and JSON export expose a source breakdown (`General` vs `Daily Register`) derived in a single pass over `expenses`.

## 2. Spreadsheet Entry Workflow

- **Date selection**: Defaults to the user's **local** `YYYY-MM-DD` date, with Previous Day, Next Day, Today, date picker, and clickable **Recent saved dates** chips.
- **Columns**: Date, Description (required), Category (required, existing active `expenseCategories`), Payee (optional), Amount (required, positive numeric in business default currency), Payment Method (default `cash`), Reference (optional), Notes (optional).
- **Keyboard navigation**: Standard `Tab` movement across inputs; `Enter` moves to the next cell or next row, and pressing `Enter` on the last cell of the last row appends a new row and focuses Description.
- **Excel / Sheets paste (`onPaste`)**: Paste tab-separated rows directly into the grid:
  - 3 columns: `Description\tCategory\tAmount`
  - 4 columns: `Date\tDescription\tCategory\tAmount` or `Description\tCategory\tPayee\tAmount`
  - 6–8 columns: `Date\tDescription\tCategory\tPayee\tAmount\tMethod\t[Reference]\t[Notes]`
  - Matches categories case-insensitively and strips thousands separators from numbers before validation.
- **Live running totals**: Shows **Unsaved Draft Total**, **Saved on Selected Date** (excluding voided entries), and **Combined Day Total** with entry counts.

## 3. Atomic & Idempotent Saves

- **All-or-nothing validation**: Every non-blank draft row is validated completely before writing any row or consuming document numbers. Errors highlight inline and preserve all unsaved rows.
- **Idempotency**: Each unsaved batch generates a `client_request_id` (enforced by partial unique index `uq_daily_expense_registers_client_req` in PostgreSQL and matched in Demo `saveDailyExpenseRegister`). On error, the same `client_request_id` is retained so retrying cannot create duplicates; a fresh ID is generated only after a successful save.
- **Immutability & Voiding**: Saved entries cannot be silently deleted. Use **Void** with a required audit reason (reusing `voidExpense` / `rpc_void_expense`).

## 4. Export & Printing

- **Export CSV**: Exports saved entries for the selected date (or filtered entries across both sources from the **General Expenses** tab).
- **Print Report**: Opens an in-app printable report preview with totals excluding voided entries (`window.print()`).

## 5. Forward-Only Live Migration

Apply `supabase/migrations/018_daily_expense_registers.sql` after migrations `001`–`017`.
- Creates `public.daily_expense_registers` with forced RLS and 4 explicit policies gated by `expenses` module and `expenses.write`.
- Adds nullable/defaulted columns `source`, `daily_register_id`, `payee_name`, and `notes` to `public.expenses`.
- Creates `public.rpc_save_daily_expense_register` (`SET search_path = ''`, explicit `REVOKE`/`GRANT`).
- Live execution requires a real Supabase / PostgreSQL 15+ instance.
