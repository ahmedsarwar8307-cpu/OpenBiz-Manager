import React from 'react';
import { ArrowLeft, CalendarClock } from 'lucide-react';
import type { NavRoute } from '../components/AppShell';

interface StageRoadmapViewProps {
  route: NavRoute;
  onBackToDashboard: () => void;
}

const STAGE_DETAILS: Record<string, { title: string; stage: number; scope: string[] }> = {
  quotations: {
    title: 'Quotations',
    stage: 2,
    scope: [
      'Draft and issued quotations with per-line tax rates and discounts',
      'Immutable customer and pricing snapshots upon issuance',
      'One-click conversion to Invoice preserving line history',
    ],
  },
  invoices: {
    title: 'Invoices',
    stage: 2,
    scope: [
      'Atomic per-business invoice numbering and locked financial snapshots',
      'Server-side Node.js PDF generation with letterhead and e-stamp',
      'Cancellation and credit-note correction workflows',
    ],
  },
  documents: {
    title: 'Documents',
    stage: 2,
    scope: [
      'Generated PDF archive attached to quotations and invoices',
      'Configurable document templates and reusable terms overrides',
      'Print-ready layouts and private share links',
    ],
  },
  payments: {
    title: 'Payments & Receivables',
    stage: 3,
    scope: [
      'Multi-invoice customer payment allocations using atomic row locking',
      'Explicit payment refunds and reversals linked to original allocations',
      'Database-derived invoice balances and payment statuses',
    ],
  },
  purchases: {
    title: 'Purchases & Vendor Bills',
    stage: 3,
    scope: [
      'Vendor purchase bills, vendor payments, and bill allocations',
      'Vendor refund/reversal records and derived payables',
    ],
  },
  expenses: {
    title: 'General Expenses',
    stage: 3,
    scope: [
      'Categorized operating expenses with optional receipt attachments',
      'Server-side filtering by category, vendor, and date range',
    ],
  },
  projects: {
    title: 'Projects & Profitability',
    stage: 4,
    scope: [
      'Link multiple invoices, purchase bills, and expenses to projects',
      'Estimated vs. actual cost breakdown (materials, labour, carriage, installation)',
      'Derived ex-tax revenue, project profit, and margin percentage',
    ],
  },
  reports: {
    title: 'Business Reports',
    stage: 5,
    scope: [
      'Transaction-derived product sales, salesperson performance, and profitability',
      'Outstanding customer receivables and vendor payables reports',
      'Filtered CSV and JSON exports',
    ],
  },
};

export const StageRoadmapView: React.FC<StageRoadmapViewProps> = ({
  route,
  onBackToDashboard,
}) => {
  const info = STAGE_DETAILS[route] ?? {
    title: route,
    stage: 2,
    scope: ['Scheduled for implementation in a subsequent authorized stage.'],
  };

  return (
    <div className="max-w-2xl mx-auto py-8">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 space-y-5">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-600 dark:text-slate-300">
            <CalendarClock className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{info.title}</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Scheduled for Stage {info.stage} · Currently in Stage 4 (Projects &amp; Reports)
            </p>
          </div>
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Per the approved staged build plan, this capability is scheduled for a later authorized stage. No placeholder balances or simulated transactions are shown here.
        </p>

        <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-2">
          <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Planned Stage {info.stage} Capabilities
          </h2>
          <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400 list-disc pl-5">
            {info.scope.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>

        <div className="pt-2">
          <button
            type="button"
            onClick={onBackToDashboard}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
};
