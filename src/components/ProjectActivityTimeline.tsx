import React from 'react';
import {
  Briefcase,
  CreditCard,
  FileText,
  History,
  Layers,
  Paperclip,
  Receipt,
  Wallet,
} from 'lucide-react';
import { formatCurrency } from '../lib/currency';
import type { ProjectActivityEvent, ProjectActivityKind, RoundingMode } from '../types/openbiz';

interface ProjectActivityTimelineProps {
  events: ProjectActivityEvent[];
  currencyOpts: {
    decimalPlacesOverride?: number | null;
    roundingMode?: RoundingMode;
  };
}

const KIND_META: Record<
  ProjectActivityKind,
  { icon: React.FC<{ className?: string }>; badgeClass: string; label: string }
> = {
  project: {
    icon: Briefcase,
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    label: 'Project',
  },
  milestone: {
    icon: Layers,
    badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
    label: 'Milestone',
  },
  invoice: {
    icon: FileText,
    badgeClass: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
    label: 'Invoice',
  },
  payment: {
    icon: CreditCard,
    badgeClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    label: 'Payment',
  },
  cost: {
    icon: Wallet,
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    label: 'Cost',
  },
  expense: {
    icon: Receipt,
    badgeClass: 'bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300',
    label: 'Expense',
  },
  document: {
    icon: Paperclip,
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    label: 'Document',
  },
  audit: {
    icon: History,
    badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
    label: 'Audit',
  },
};

export const ProjectActivityTimeline: React.FC<ProjectActivityTimelineProps> = ({
  events,
  currencyOpts,
}) => {
  if (events.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
        No recorded project activity yet.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
      {events.map((ev) => {
        const meta = KIND_META[ev.kind];
        const Icon = meta.icon;
        return (
          <div key={ev.id} className="flex items-start justify-between gap-3 px-4 py-3 text-xs">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`mt-0.5 rounded-md p-1.5 shrink-0 ${meta.badgeClass}`}>
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                  {ev.title}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {ev.detail}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400 tabular-nums-mono">
                  {ev.date} · {meta.label}
                </div>
              </div>
            </div>
            {ev.amount && ev.currency ? (
              <div className="shrink-0 font-semibold tabular-nums-mono text-slate-800 dark:text-slate-200">
                {formatCurrency(ev.amount, ev.currency, currencyOpts)}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};
