import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppShell, type NavRoute } from './components/AppShell';
import { NewBusinessModal } from './components/NewBusinessModal';
import { demoStore } from './data/demoStore';
import { createRepository } from './data/repository';
import { getSupabaseClient } from './lib/supabase';
import type { Business, BusinessWorkspaceSnapshot, Invoice, WorkspaceMode } from './types/openbiz';
import { AuthEntryView } from './views/AuthEntryView';
import { DashboardView } from './views/DashboardView';
import { DocumentsView } from './views/DocumentsView';
import { ExpensesView } from './views/ExpensesView';
import { InvoicesView } from './views/InvoicesView';
import { PartiesView } from './views/PartiesView';
import { PaymentsView } from './views/PaymentsView';
import { ProductsView } from './views/ProductsView';
import { ProjectsView } from './views/ProjectsView';
import { PurchasesView } from './views/PurchasesView';
import { QuotationsView } from './views/QuotationsView';
import { ReportsView } from './views/ReportsView';
import { SalespeopleView } from './views/SalespeopleView';
import { SettingsView, type SettingsTab } from './views/SettingsView';
import { StageRoadmapView } from './views/StageRoadmapView';

export const App: React.FC = () => {
  const [mode, setMode] = useState<WorkspaceMode | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('openbiz_theme') === 'dark';
  });

  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [activeBusinessId, setActiveBusinessId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<BusinessWorkspaceSnapshot | null>(null);
  const [activeRoute, setActiveRoute] = useState<NavRoute>('dashboard');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('profile');
  const [preselectedInvoiceForPayment, setPreselectedInvoiceForPayment] = useState<Invoice | null>(null);
  const [newBusinessOpen, setNewBusinessOpen] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [demoCorruptedError, setDemoCorruptedError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    window.localStorage.setItem('openbiz_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  // Check if a live Supabase session already exists; never auto-enter demo silently
  useEffect(() => {
    let cancelled = false;
    async function init() {
      const sb = getSupabaseClient();
      if (!sb) {
        setCheckingAuth(false);
        return;
      }
      try {
        const { data } = await sb.auth.getSession();
        if (!cancelled && data.session) {
          setMode('live');
        }
      } finally {
        if (!cancelled) setCheckingAuth(false);
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, []);

  const repo = useMemo(() => (mode ? createRepository(mode) : null), [mode]);

  const loadWorkspace = useCallback(async (preferredBusinessId?: string) => {
    if (!repo) return;
    setWorkspaceError(null);
    setDemoCorruptedError(null);
    try {
      if (mode === 'demo') {
        const health = await demoStore.init();
        if (health.status === 'corrupted') {
          setDemoCorruptedError(health.corruptionError || 'Demo IndexedDB data could not be verified.');
          return;
        }
      }
      const list = await repo.listBusinesses();
      setBusinesses(list);
      if (list.length === 0) {
        setActiveBusinessId(null);
        setSnapshot(null);
        return;
      }
      const chosenId =
        preferredBusinessId && list.some((b) => b.id === preferredBusinessId)
          ? preferredBusinessId
          : activeBusinessId && list.some((b) => b.id === activeBusinessId)
            ? activeBusinessId
            : list[0].id;
      setActiveBusinessId(chosenId);
      const snap = await repo.getWorkspaceSnapshot(chosenId);
      setSnapshot(snap);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Failed to load workspace.');
    }
  }, [repo, mode, activeBusinessId]);

  useEffect(() => {
    if (mode) {
      loadWorkspace();
    } else {
      setBusinesses([]);
      setActiveBusinessId(null);
      setSnapshot(null);
      setDemoCorruptedError(null);
    }
  }, [mode, loadWorkspace]);

  const handleExitWorkspace = async () => {
    if (mode === 'live') {
      const sb = getSupabaseClient();
      if (sb) await sb.auth.signOut();
    }
    setMode(null);
    setActiveRoute('dashboard');
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-xs text-slate-500">
        Checking workspace session...
      </div>
    );
  }

  if (!mode || !repo) {
    return (
      <AuthEntryView
        onEnterDemo={() => setMode('demo')}
        onAuthenticated={() => setMode('live')}
      />
    );
  }

  if (mode === 'demo' && demoCorruptedError) {
    const handleDownloadRaw = () => {
      const raw = demoStore.exportCorruptedBackup();
      if (!raw) return;
      const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `openbiz-demo-corrupted-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    };
    const handleResetCorrupted = async () => {
      await demoStore.recoverFromCorruption('reset');
      await loadWorkspace();
    };
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-lg w-full rounded-xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Demo Storage Recovery Required
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Stored Demo Workspace data failed integrity validation and was preserved without silent overwriting:
          </p>
          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-3 text-xs text-amber-800 dark:text-amber-200 font-mono break-all">
            {demoCorruptedError}
          </div>
          <div className="flex flex-wrap gap-2">
            {demoStore.exportCorruptedBackup() ? (
              <button
                type="button"
                onClick={handleDownloadRaw}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Download Raw Backup Payload
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleResetCorrupted}
              className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-medium text-white"
            >
              Reset Demo Workspace
            </button>
            <button
              type="button"
              onClick={handleExitWorkspace}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Back to Sign-In
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Live user with zero businesses yet: clean onboarding (never auto-seed demo records!)
  if (businesses.length === 0 && !workspaceError) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <NewBusinessModal
          canClose={false}
          onClose={() => {}}
          onCreate={async (input) => {
            const created = await repo.createBusiness(input);
            await loadWorkspace(created.id);
          }}
        />
      </div>
    );
  }

  if (workspaceError || !snapshot) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {workspaceError ? 'Workspace Load Error' : 'Loading Workspace...'}
          </h1>
          {workspaceError ? (
            <>
              <p className="text-xs text-red-600 dark:text-red-400">{workspaceError}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => loadWorkspace()}
                  className="px-3.5 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={handleExitWorkspace}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
                >
                  Back to Sign-In
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  const refreshSnapshot = async () => {
    await loadWorkspace(snapshot.business.id);
  };

  const renderMainContent = () => {
    const bizKey = snapshot.business.id;
    switch (activeRoute) {
      case 'dashboard':
        return (
          <DashboardView
            key={bizKey}
            mode={mode}
            repo={repo}
            snapshot={snapshot}
            onNavigate={setActiveRoute}
          />
        );
      case 'customers':
        return <PartiesView key={`${bizKey}-customer`} defaultRole="customer" repo={repo} snapshot={snapshot} />;
      case 'vendors':
        return <PartiesView key={`${bizKey}-vendor`} defaultRole="vendor" repo={repo} snapshot={snapshot} />;
      case 'products':
        return (
          <ProductsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
          />
        );
      case 'salespeople':
        return <SalespeopleView key={bizKey} repo={repo} snapshot={snapshot} />;
      case 'quotations':
        return (
          <QuotationsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
            onNavigate={setActiveRoute}
          />
        );
      case 'invoices':
        return (
          <InvoicesView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
            onRecordPayment={(inv) => {
              setPreselectedInvoiceForPayment(inv);
              setActiveRoute('payments');
            }}
          />
        );
      case 'payments':
        return (
          <PaymentsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
            preselectedInvoice={preselectedInvoiceForPayment}
            onClearPreselectedInvoice={() => setPreselectedInvoiceForPayment(null)}
          />
        );
      case 'purchases':
        return (
          <PurchasesView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
          />
        );
      case 'expenses':
        return (
          <ExpensesView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
          />
        );
      case 'projects':
        return (
          <ProjectsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
          />
        );
      case 'reports':
        return (
          <ReportsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
          />
        );
      case 'documents':
        return (
          <DocumentsView
            key={bizKey}
            repo={repo}
            snapshot={snapshot}
            onRefreshSnapshot={refreshSnapshot}
            onNavigate={setActiveRoute}
            onOpenBrandingSettings={() => {
              setSettingsTab('assets');
              setActiveRoute('settings');
            }}
          />
        );
      case 'settings':
        return (
          <SettingsView
            key={bizKey}
            mode={mode}
            repo={repo}
            snapshot={snapshot}
            initialTab={settingsTab}
            onRefresh={refreshSnapshot}
            onResetDemo={
              mode === 'demo'
                ? () => {
                    demoStore.reset();
                    loadWorkspace();
                  }
                : undefined
            }
          />
        );
      default:
        return (
          <StageRoadmapView
            route={activeRoute}
            onBackToDashboard={() => setActiveRoute('dashboard')}
          />
        );
    }
  };

  return (
    <>
      <AppShell
        mode={mode}
        repo={repo}
        businesses={businesses}
        snapshot={snapshot}
        activeRoute={activeRoute}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onNavigate={setActiveRoute}
        onSelectBusiness={(id) => loadWorkspace(id)}
        onOpenNewBusinessModal={() => setNewBusinessOpen(true)}
        onExitWorkspace={handleExitWorkspace}
        onRefreshSnapshot={refreshSnapshot}
      >
        {renderMainContent()}
      </AppShell>

      {newBusinessOpen ? (
        <NewBusinessModal
          canClose={true}
          onClose={() => setNewBusinessOpen(false)}
          onCreate={async (input) => {
            const created = await repo.createBusiness(input);
            setNewBusinessOpen(false);
            await loadWorkspace(created.id);
          }}
        />
      ) : null}
    </>
  );
};

export default App;
