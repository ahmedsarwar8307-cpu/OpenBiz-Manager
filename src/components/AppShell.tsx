import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  CreditCard,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Package,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  Settings,
  ShoppingBag,
  Sun,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { hasRolePermission, ROLE_LABELS } from '../lib/rbac';
import type {
  Business,
  BusinessWorkspaceSnapshot,
  ModuleKey,
  NavigationIntent,
  Party,
  PermissionKey,
  Product,
  Salesperson,
  WorkspaceMode,
} from '../types/openbiz';
import { OfflineIndicator, PWAInstallButton } from './PWAControls';

export type NavRoute =
  | 'dashboard'
  | 'customers'
  | 'vendors'
  | 'products'
  | 'quotations'
  | 'invoices'
  | 'payments'
  | 'projects'
  | 'purchases'
  | 'expenses'
  | 'returns_warehouse'
  | 'cash_bank'
  | 'salespeople'
  | 'reports'
  | 'documents'
  | 'settings';

export type NavSectionKey = 'overview' | 'sales' | 'purchases' | 'operations' | 'insights';

interface NavItemConfig {
  id: NavRoute;
  label: string;
  icon: React.FC<{ className?: string }>;
  moduleKey?: ModuleKey;
  section: NavSectionKey;
}

const NAV_SECTIONS: Array<{ key: NavSectionKey; label: string }> = [
  { key: 'overview', label: 'Overview' },
  { key: 'sales', label: 'Sales & Receivables' },
  { key: 'purchases', label: 'Purchases & Expenses' },
  { key: 'operations', label: 'Catalog & Operations' },
  { key: 'insights', label: 'Insights & Admin' },
];

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, section: 'overview' },
  { id: 'customers', label: 'Customers', icon: Users, moduleKey: 'core_crm_catalog', section: 'sales' },
  { id: 'quotations', label: 'Quotations', icon: FileText, moduleKey: 'sales_quotations', section: 'sales' },
  { id: 'invoices', label: 'Invoices', icon: FileSpreadsheet, moduleKey: 'sales_invoices', section: 'sales' },
  { id: 'payments', label: 'Payments', icon: CreditCard, moduleKey: 'payments', section: 'sales' },
  { id: 'vendors', label: 'Vendors', icon: Building2, moduleKey: 'core_crm_catalog', section: 'purchases' },
  { id: 'purchases', label: 'Purchases', icon: ShoppingBag, moduleKey: 'purchases', section: 'purchases' },
  { id: 'expenses', label: 'Expenses', icon: Receipt, moduleKey: 'expenses', section: 'purchases' },
  { id: 'cash_bank', label: 'Cash & Bank', icon: Landmark, moduleKey: 'cash_bank', section: 'purchases' },
  { id: 'products', label: 'Products & Services', icon: Package, moduleKey: 'core_crm_catalog', section: 'operations' },
  { id: 'returns_warehouse', label: 'Returns & Warehouse', icon: RotateCcw, moduleKey: 'returns_warehouse', section: 'operations' },
  { id: 'projects', label: 'Projects', icon: Briefcase, moduleKey: 'projects', section: 'operations' },
  { id: 'salespeople', label: 'Salespeople', icon: UserCheck, moduleKey: 'salespeople', section: 'operations' },
  { id: 'reports', label: 'Reports', icon: BarChart3, section: 'insights' },
  { id: 'documents', label: 'Documents', icon: FolderOpen, section: 'insights' },
  { id: 'settings', label: 'Settings', icon: Settings, section: 'insights' },
];

interface AppShellProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  businesses: Business[];
  snapshot: BusinessWorkspaceSnapshot;
  activeRoute: NavRoute;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onNavigate: (route: NavRoute, intent?: NavigationIntent) => void;
  onSelectBusiness: (businessId: string) => void;
  onOpenNewBusinessModal: () => void;
  onExitWorkspace: () => void;
  onRefreshSnapshot: () => void;
  children: React.ReactNode;
}

interface GlobalSearchResult {
  kind:
    | 'Customer'
    | 'Vendor'
    | 'Product'
    | 'Service'
    | 'Salesperson'
    | 'Quotation'
    | 'Invoice'
    | 'Customer Payment'
    | 'Credit Note'
    | 'Purchase Bill'
    | 'Vendor Payment'
    | 'Expense'
    | 'Project';
  id: string;
  label: string;
  sublabel: string;
  route: NavRoute;
  searchHint?: string;
}

export const AppShell: React.FC<AppShellProps> = ({
  mode,
  repo,
  businesses,
  snapshot,
  activeRoute,
  darkMode,
  onToggleDarkMode,
  onNavigate,
  onSelectBusiness,
  onOpenNewBusinessModal,
  onExitWorkspace,
  onRefreshSnapshot,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [bizMenuOpen, setBizMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<NavSectionKey, boolean>>({
    overview: false,
    sales: false,
    purchases: false,
    operations: false,
    insights: false,
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GlobalSearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const desktopSearchRef = useRef<HTMLInputElement>(null);
  const mobileSearchRef = useRef<HTMLInputElement>(null);

  const enabledModuleKeys = useMemo(() => {
    const set = new Set<ModuleKey>();
    snapshot.modules.forEach((m) => {
      if (m.isEnabled) set.add(m.moduleKey);
    });
    return set;
  }, [snapshot.modules]);

  const rbacEnabled = enabledModuleKeys.has('employee_rbac');
  const canDo = useMemo(() => {
    const role = snapshot.currentRole ?? 'owner';
    const rules = snapshot.rolePermissions ?? [];
    return (perm: PermissionKey) => hasRolePermission(role, perm, rules, rbacEnabled);
  }, [snapshot.currentRole, snapshot.rolePermissions, rbacEnabled]);

  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => !item.moduleKey || enabledModuleKeys.has(item.moduleKey)),
    [enabledModuleKeys],
  );

  // Auto-expand the sidebar section containing the active route
  useEffect(() => {
    const activeItem = NAV_ITEMS.find((i) => i.id === activeRoute);
    if (activeItem) {
      setCollapsedSections((prev) => (prev[activeItem.section] ? { ...prev, [activeItem.section]: false } : prev));
    }
  }, [activeRoute]);

  const unreadCount = useMemo(
    () => snapshot.notifications.filter((n) => !n.readAt).length,
    [snapshot.notifications],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (window.innerWidth < 768) {
          setMobileSearchOpen(true);
          setTimeout(() => mobileSearchRef.current?.focus(), 20);
        } else {
          desktopSearchRef.current?.focus();
        }
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setBizMenuOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);
    const timer = setTimeout(async () => {
      try {
        const emptyPage = { items: [], total: 0, page: 1, pageSize: 3, totalPages: 1 };
        const canReadWorkspace = canDo('documents.read');
        const [
          partiesRes,
          productsRes,
          spRes,
          quotesRes,
          invoicesRes,
          paymentsRes,
          cnRes,
          billsRes,
          vpRes,
          expRes,
          projRes,
        ] = await Promise.all([
          canReadWorkspace
            ? repo.queryParties(snapshot.business.id, { search: q, pageSize: 4 })
            : Promise.resolve(emptyPage as { items: Party[] }),
          canReadWorkspace
            ? repo.queryProducts(snapshot.business.id, { search: q, pageSize: 4 })
            : Promise.resolve(emptyPage as { items: Product[] }),
          canReadWorkspace && enabledModuleKeys.has('salespeople')
            ? repo.querySalespeople(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage as { items: Salesperson[] }),
          canReadWorkspace && enabledModuleKeys.has('sales_quotations')
            ? repo.queryQuotations(snapshot.business.id, { search: q, pageSize: 4 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('sales_invoices')
            ? repo.queryInvoices(snapshot.business.id, { search: q, pageSize: 4 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('payments')
            ? repo.queryCustomerPayments(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('payments')
            ? repo.queryCreditNotes(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('purchases')
            ? repo.queryPurchaseBills(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('purchases')
            ? repo.queryVendorPayments(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('expenses')
            ? repo.queryExpenses(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
          canReadWorkspace && enabledModuleKeys.has('projects')
            ? repo.queryProjects(snapshot.business.id, { search: q, pageSize: 3 })
            : Promise.resolve(emptyPage),
        ]);

        if (cancelled) return;
        const results: GlobalSearchResult[] = [];
        projRes.items.forEach((pr) => {
          results.push({
            kind: 'Project',
            id: pr.id,
            label: `${pr.projectCode} · ${pr.name}`,
            sublabel: `Status: ${pr.status}`,
            route: 'projects',
          });
        });
        invoicesRes.items.forEach((inv) => {
          results.push({
            kind: 'Invoice',
            id: inv.id,
            label: inv.documentNumber || `Draft Invoice (${inv.issueDate})`,
            sublabel: `${inv.partySnapshot?.displayName || inv.recipientSnapshot?.displayName || 'Customer'} · ${inv.transactionCurrency} ${inv.grandTotal}`,
            route: 'invoices',
          });
        });
        paymentsRes.items.forEach((p) => {
          results.push({
            kind: 'Customer Payment',
            id: p.id,
            label: p.documentNumber,
            sublabel: `${p.paymentDate} · ${p.transactionCurrency} ${p.amount}`,
            route: 'payments',
            searchHint: p.documentNumber,
          });
        });
        cnRes.items.forEach((cn) => {
          results.push({
            kind: 'Credit Note',
            id: cn.id,
            label: cn.documentNumber,
            sublabel: `${cn.issueDate} · ${cn.transactionCurrency} ${cn.totalAmount}`,
            route: 'payments',
            searchHint: cn.documentNumber,
          });
        });
        billsRes.items.forEach((b) => {
          results.push({
            kind: 'Purchase Bill',
            id: b.id,
            label: b.documentNumber || `Draft Bill (${b.issueDate})`,
            sublabel: `${b.partySnapshot?.displayName || 'Vendor'} · ${b.transactionCurrency} ${b.grandTotal}`,
            route: 'purchases',
          });
        });
        vpRes.items.forEach((vp) => {
          results.push({
            kind: 'Vendor Payment',
            id: vp.id,
            label: vp.documentNumber,
            sublabel: `${vp.paymentDate} · ${vp.transactionCurrency} ${vp.amount}`,
            route: 'purchases',
            searchHint: vp.documentNumber,
          });
        });
        expRes.items.forEach((exp) => {
          results.push({
            kind: 'Expense',
            id: exp.id,
            label: `${exp.documentNumber} · ${exp.description}`,
            sublabel: `${exp.expenseDate} · ${exp.transactionCurrency} ${exp.totalAmount}`,
            route: 'expenses',
            searchHint: exp.documentNumber,
          });
        });
        quotesRes.items.forEach((qt) => {
          results.push({
            kind: 'Quotation',
            id: qt.id,
            label: qt.documentNumber || `Draft Quotation (${qt.issueDate})`,
            sublabel: `${qt.partySnapshot?.displayName || qt.recipientSnapshot?.displayName || 'Customer'} · ${qt.transactionCurrency} ${qt.grandTotal}`,
            route: 'quotations',
          });
        });
        partiesRes.items.forEach((p: Party) => {
          const isCust = p.roles.some((r) => r.role === 'customer');
          results.push({
            kind: isCust ? 'Customer' : 'Vendor',
            id: p.id,
            label: p.displayName,
            sublabel: p.email || p.phone || p.taxId || 'Business Partner',
            route: isCust ? 'customers' : 'vendors',
          });
        });
        productsRes.items.forEach((pr: Product) => {
          results.push({
            kind: pr.itemType === 'service' ? 'Service' : 'Product',
            id: pr.id,
            label: pr.name,
            sublabel: pr.sku || pr.itemType,
            route: 'products',
          });
        });
        spRes.items.forEach((sp: Salesperson) => {
          results.push({
            kind: 'Salesperson',
            id: sp.id,
            label: sp.name,
            sublabel: sp.email || `${sp.commissionRate}%`,
            route: 'salespeople',
          });
        });
        setSearchResults(results);
        setSearchLoading(false);
      } catch (err) {
        if (!cancelled) {
          setSearchResults([]);
          setSearchError(err instanceof Error ? err.message : 'Global search failed.');
          setSearchLoading(false);
        }
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, repo, snapshot.business.id, enabledModuleKeys, canDo]);

  const activeNavItem = NAV_ITEMS.find((i) => i.id === activeRoute) ?? NAV_ITEMS[0];

  const handleMarkNotificationRead = async (id: string) => {
    await repo.markNotificationRead(snapshot.business.id, id);
    onRefreshSnapshot();
  };

  const handleSelectSearchResult = (res: GlobalSearchResult) => {
    onNavigate(res.route, {
      recordId: res.id,
      recordKind: res.kind,
      searchHint: res.searchHint,
      token: Date.now(),
    });
    setSearchOpen(false);
    setMobileSearchOpen(false);
    setSearchQuery('');
  };

  const renderSearchDropdown = () => {
    if (!searchOpen || !searchQuery.trim()) return null;
    return (
      <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg max-h-72 overflow-y-auto">
        {searchLoading ? (
          <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Searching {snapshot.business.name}...
          </div>
        ) : searchError ? (
          <div role="alert" className="px-3 py-3 text-xs text-red-600 dark:text-red-400">
            {searchError}
          </div>
        ) : searchResults.length === 0 ? (
          <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
            No matching records in {snapshot.business.name}.
          </div>
        ) : (
          searchResults.map((res) => (
            <button
              key={`${res.kind}-${res.id}`}
              type="button"
              onClick={() => handleSelectSearchResult(res)}
              className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                  {res.label}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {res.sublabel}
                </div>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0 ml-2">
                {res.kind}
              </span>
            </button>
          ))
        )}
      </div>
    );
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => { onNavigate('dashboard'); setMobileMenuOpen(false); }}
          className="flex items-center gap-2.5 text-left"
        >
          <div className="h-7 w-7 rounded-md bg-slate-900 dark:bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Building2 className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            OpenBiz Manager
          </span>
        </button>
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Business Switcher */}
      <div className="p-3 border-b border-slate-200 dark:border-slate-800 relative">
        <button
          type="button"
          onClick={() => setBizMenuOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {snapshot.business.name}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
              {snapshot.business.defaultCurrency} · {snapshot.business.countryCode}
            </div>
          </div>
          <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
        </button>

        {bizMenuOpen ? (
          <div className="absolute left-3 right-3 top-full mt-1 z-30 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1">
            <div className="px-3 py-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Switch Business
            </div>
            {businesses.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => {
                  onSelectBusiness(b.id);
                  setBizMenuOpen(false);
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span className="truncate">{b.name}</span>
                <span className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-500">
                  {b.defaultCurrency}
                  {b.id === snapshot.business.id ? <Check className="h-3.5 w-3.5 text-blue-600" /> : null}
                </span>
              </button>
            ))}
            <div className="border-t border-slate-100 dark:border-slate-800 mt-1 pt-1">
              <button
                type="button"
                onClick={() => {
                  setBizMenuOpen(false);
                  onOpenNewBusinessModal();
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Create New Business
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Grouped Collapsible Navigation Links */}
      <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-3">
        {NAV_SECTIONS.map((sec) => {
          const items = visibleNavItems.filter((i) => i.section === sec.key);
          if (items.length === 0) return null;
          const isCollapsed = collapsedSections[sec.key];
          return (
            <div key={sec.key} className="space-y-0.5">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => setCollapsedSections((prev) => ({ ...prev, [sec.key]: !prev[sec.key] }))}
                className="w-full flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
              >
                <span>{sec.label}</span>
                {isCollapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
              {!isCollapsed
                ? items.map((item) => {
                    const Icon = item.icon;
                    const active = activeRoute === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onNavigate(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-slate-900 dark:bg-blue-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })
                : null}
            </div>
          );
        })}
      </nav>

      {/* Bottom Session Info */}
      <div className="border-t border-slate-200 dark:border-slate-800 p-3 space-y-2">
        <div className="px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
          <div>{mode === 'demo' ? 'Mode: Isolated Demo Store' : 'Mode: Live Cloud (RLS)'}</div>
          {enabledModuleKeys.has('employee_rbac') || (snapshot.currentRole && snapshot.currentRole !== 'owner') ? (
            <div className="text-slate-700 dark:text-slate-300 font-medium">
              Role: {ROLE_LABELS[snapshot.currentRole ?? 'owner']}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onExitWorkspace}
          className="w-full flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <LogOut className="h-3.5 w-3.5" />
          {mode === 'demo' ? 'Exit to Owner Sign-In' : 'Sign Out'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="sticky top-0 h-screen">{renderSidebarContent()}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[85vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 h-full z-10">
            {renderSidebarContent()}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
          <div className="h-14 px-4 lg:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
                <span className="hidden sm:inline truncate max-w-[180px]">{snapshot.business.name}</span>
                <span className="hidden sm:inline" aria-hidden="true">/</span>
                <span className="font-semibold text-sm text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {activeNavItem.label}
                </span>
              </div>
            </div>

            {/* Desktop Global Search */}
            <div className="relative flex-1 max-w-md hidden md:block">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={desktopSearchRef}
                type="search"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder="Search invoices, payments, bills, parties... (Ctrl+K)"
                aria-label="Global search"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              {renderSearchDropdown()}
            </div>

            {/* Right Header Controls */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                aria-label="Toggle mobile search"
                onClick={() => {
                  setMobileSearchOpen((v) => !v);
                  setTimeout(() => mobileSearchRef.current?.focus(), 20);
                }}
                className="md:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Search className="h-4 w-4" />
              </button>

              <PWAInstallButton />

              {/* Notifications */}
              <div className="relative">
                <button
                  type="button"
                  aria-label="Notifications"
                  onClick={() => setNotifOpen((v) => !v)}
                  className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Bell className="h-4 w-4" />
                  {unreadCount > 0 ? (
                    <span className="absolute -top-1 -right-1 h-4 min-w-[16px] rounded-full bg-blue-600 px-1 text-[10px] font-medium text-white flex items-center justify-center tabular-nums-mono">
                      {unreadCount}
                    </span>
                  ) : null}
                </button>

                {notifOpen ? (
                  <div className="absolute right-0 top-full mt-1 w-80 z-30 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">Notifications</span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-slate-400 hover:text-slate-600"
                      >
                        Close
                      </button>
                    </div>
                    {snapshot.notifications.length === 0 ? (
                      <p className="text-xs text-slate-500 py-2">No notifications.</p>
                    ) : (
                      snapshot.notifications.map((n) => (
                        <div
                          key={n.id}
                          className="rounded-md border border-slate-100 dark:border-slate-800 p-2.5 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900 dark:text-slate-100">{n.title}</span>
                            {!n.readAt ? (
                              <button
                                type="button"
                                onClick={() => handleMarkNotificationRead(n.id)}
                                className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                              >
                                Mark read
                              </button>
                            ) : null}
                          </div>
                          <p className="text-slate-600 dark:text-slate-400">{n.body}</p>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </div>

              {/* Theme Toggle */}
              <button
                type="button"
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                onClick={onToggleDarkMode}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Mobile Search Bar */}
          {mobileSearchOpen ? (
            <div className="md:hidden px-4 pb-3 relative">
              <div className="relative">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={mobileSearchRef}
                  type="search"
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  placeholder="Search invoices, payments, bills, parties..."
                  aria-label="Mobile global search"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-8 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  aria-label="Close mobile search"
                  onClick={() => {
                    setMobileSearchOpen(false);
                    setSearchOpen(false);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                {renderSearchDropdown()}
              </div>
            </div>
          ) : null}
        </header>

        {/* Persistent Environment Indicator */}
        {mode === 'demo' ? (
          <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 px-4 lg:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-100 no-print">
            <span>
              <strong>Demo Workspace</strong> · Isolated sample data stored locally in this browser. Never mixed with live cloud workspaces.
            </span>
            <button
              type="button"
              onClick={onExitWorkspace}
              className="font-medium underline hover:no-underline whitespace-nowrap"
            >
              Switch to Owner Sign-In
            </button>
          </div>
        ) : (
          <div className="bg-emerald-50/70 dark:bg-emerald-950/40 border-b border-emerald-200 dark:border-emerald-900 px-4 lg:px-6 py-1.5 flex items-center justify-between text-xs text-emerald-900 dark:text-emerald-100 no-print">
            <span>
              <strong>Live Cloud Workspace</strong> · {snapshot.business.name} · Protected by authenticated session &amp; PostgreSQL RLS
            </span>
          </div>
        )}

        {/* Page Viewport */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1320px] w-full mx-auto">
          {children}
        </main>
      </div>

      <OfflineIndicator />
    </div>
  );
};
