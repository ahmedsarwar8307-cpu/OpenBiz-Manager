import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  Archive,
  Briefcase,
  Building2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Link2,
  Lock,
  Paperclip,
  Plus,
  Receipt,
  Search,
  Trash2,
  Unlink,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { exportRowsToCsv } from '../lib/csvExport';
import { CURRENCIES, formatCurrency, getEffectiveDecimalPlaces } from '../lib/currency';
import { validateProjectRecipient } from '../lib/validation';
import { DocumentPrintPreviewModal } from '../components/DocumentPrintPreviewModal';
import { ProjectActivityTimeline } from '../components/ProjectActivityTimeline';
import { ProjectBillingScheduleTab } from '../components/ProjectBillingScheduleTab';
import { SearchableRecordPicker, type PickerOption } from '../components/SearchableRecordPicker';
import type { NavRoute } from '../components/AppShell';
import type {
  BusinessWorkspaceSnapshot,
  DerivedInvoiceBalanceDetails,
  Expense,
  Invoice,
  NavigationIntent,
  OneTimeRecipientSnapshot,
  PaginatedResult,
  Party,
  Project,
  ProjectActivityEvent,
  ProjectCost,
  ProjectCostCategory,
  ProjectCustomerMode,
  ProjectDocumentRecord,
  ProjectDocumentType,
  ProjectExpenseLink,
  ProjectInvoiceLink,
  ProjectMilestone,
  ProjectMilestoneInvoiceLink,
  ProjectProfitabilitySummary,
  ProjectStatus,
  PurchaseBill,
} from '../types/openbiz';

interface ProjectsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  navigationIntent?: NavigationIntent | null;
  onNavigate?: (route: NavRoute, intent?: NavigationIntent) => void;
}

const PROJECT_STATUSES: Array<{ value: ProjectStatus; label: string }> = [
  { value: 'planned', label: 'Planned' },
  { value: 'active', label: 'Active' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const COST_CATEGORIES: Array<{ value: ProjectCostCategory; label: string }> = [
  { value: 'materials', label: 'Materials' },
  { value: 'installation', label: 'Installation' },
  { value: 'carriage', label: 'Carriage & Freight' },
  { value: 'labour', label: 'Labour & Subcontract' },
  { value: 'other', label: 'Other Direct Cost' },
];

const DOCUMENT_TYPES: Array<{ value: ProjectDocumentType; label: string }> = [
  { value: 'contract', label: 'Contract / Agreement' },
  { value: 'boq', label: 'Bill of Quantities (BOQ)' },
  { value: 'drawing', label: 'Technical Drawing' },
  { value: 'delivery_note', label: 'Delivery Note' },
  { value: 'site_photo', label: 'Site Photo' },
  { value: 'general', label: 'General Document' },
];

function formatProjectStatus(status: ProjectStatus): string {
  return PROJECT_STATUSES.find((s) => s.value === status)?.label ?? status;
}

function formatCostCategory(cat: ProjectCostCategory): string {
  return COST_CATEGORIES.find((c) => c.value === cat)?.label ?? cat;
}

function formatDocType(docType: ProjectDocumentType): string {
  return DOCUMENT_TYPES.find((d) => d.value === docType)?.label ?? docType;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  navigationIntent,
  onNavigate,
}) => {
  const projectsEnabled = snapshot.modules.some((m) => m.moduleKey === 'projects' && m.isEnabled);
  const baseCurrency = snapshot.business.defaultCurrency;
  const currencyOpts = useMemo(
    () => ({
      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
      roundingMode: snapshot.settings.roundingMode,
    }),
    [snapshot.settings.decimalPlacesOverride, snapshot.settings.roundingMode],
  );
  const today = new Date().toISOString().slice(0, 10);

  // Filters & List State
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProjectStatus | 'all'>('all');
  const [partyFilter, setPartyFilter] = useState('all');
  const [page, setPage] = useState(1);

  const [projectsResult, setProjectsResult] = useState<PaginatedResult<Project> | null>(null);
  const [profitabilityMap, setProfitabilityMap] = useState<Record<string, ProjectProfitabilitySummary>>({});
  const [parties, setParties] = useState<Party[]>([]);
  const [allInvoices, setAllInvoices] = useState<Invoice[]>([]);
  const [invoiceBalances, setInvoiceBalances] = useState<Record<string, DerivedInvoiceBalanceDetails>>({});
  const [allInvoiceLinks, setAllInvoiceLinks] = useState<ProjectInvoiceLink[]>([]);
  const [allExpenses, setAllExpenses] = useState<Expense[]>([]);
  const [allExpenseLinks, setAllExpenseLinks] = useState<ProjectExpenseLink[]>([]);
  const [allBills, setAllBills] = useState<PurchaseBill[]>([]);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<
    'overview' | 'milestones' | 'invoices' | 'costs' | 'expenses' | 'activity'
  >('overview');
  const [projectCosts, setProjectCosts] = useState<ProjectCost[]>([]);
  const [projectDocuments, setProjectDocuments] = useState<ProjectDocumentRecord[]>([]);
  const [projectMilestones, setProjectMilestones] = useState<ProjectMilestone[]>([]);
  const [projectMilestoneLinks, setProjectMilestoneLinks] = useState<ProjectMilestoneInvoiceLink[]>([]);
  const [projectActivity, setProjectActivity] = useState<ProjectActivityEvent[]>([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Project Create / Edit Modal
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [projCode, setProjCode] = useState('');
  const [projName, setProjName] = useState('');
  const [projCustomerMode, setProjCustomerMode] = useState<ProjectCustomerMode>('saved');
  const [projPartyId, setProjPartyId] = useState('');
  const [projPartyLabel, setProjPartyLabel] = useState('');
  const [projOneTimeName, setProjOneTimeName] = useState('');
  const [projOneTimeLegalName, setProjOneTimeLegalName] = useState('');
  const [projOneTimePhone, setProjOneTimePhone] = useState('');
  const [projOneTimeEmail, setProjOneTimeEmail] = useState('');
  const [projOneTimeAddress, setProjOneTimeAddress] = useState('');
  const [projOneTimeTaxId, setProjOneTimeTaxId] = useState('');
  const [projFieldErrors, setProjFieldErrors] = useState<Record<string, string>>({});
  const [projStatus, setProjStatus] = useState<ProjectStatus>('active');
  const [projStartDate, setProjStartDate] = useState(today);
  const [projTargetEndDate, setProjTargetEndDate] = useState('');
  const [projActualEndDate, setProjActualEndDate] = useState('');
  const [projCurrency, setProjCurrency] = useState(baseCurrency);
  const [projRate, setProjRate] = useState('1');
  const [projContractValue, setProjContractValue] = useState('0');
  const [projContractDate, setProjContractDate] = useState('');
  const [projEstRev, setProjEstRev] = useState('0');
  const [projEstCost, setProjEstCost] = useState('0');
  const [projDesc, setProjDesc] = useState('');
  const [projNotes, setProjNotes] = useState('');
  const [partyFilterLabel, setPartyFilterLabel] = useState('');
  const [invoiceToLinkLabel, setInvoiceToLinkLabel] = useState('');
  const [expenseToLinkLabel, setExpenseToLinkLabel] = useState('');
  const [costPartyLabel, setCostPartyLabel] = useState('');
  const [costBillLabel, setCostBillLabel] = useState('');

  // Archive Confirmation Modal
  const [archivingProject, setArchivingProject] = useState<Project | null>(null);

  // Record Project Cost Modal
  const [costModalOpen, setCostModalOpen] = useState(false);
  const [costCategory, setCostCategory] = useState<ProjectCostCategory>('materials');
  const [costDate, setCostDate] = useState(today);
  const [costDesc, setCostDesc] = useState('');
  const [costPartyId, setCostPartyId] = useState('');
  const [costBillId, setCostBillId] = useState('');
  const [costRef, setCostRef] = useState('');
  const [costCurrency, setCostCurrency] = useState(baseCurrency);
  const [costRate, setCostRate] = useState('1');
  const [costAmount, setCostAmount] = useState('0');

  // Void Project Cost Modal
  const [voidingCost, setVoidingCost] = useState<ProjectCost | null>(null);
  const [voidCostReason, setVoidCostReason] = useState('');

  // Link Invoice / Link Expense / Add Document inputs
  const [invoiceToLink, setInvoiceToLink] = useState('');
  const [invoiceLinkNotes, setInvoiceLinkNotes] = useState('');
  const [expenseToLink, setExpenseToLink] = useState('');
  const [expenseLinkNotes, setExpenseLinkNotes] = useState('');
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [unlinkingInvoice, setUnlinkingInvoice] = useState<Invoice | null>(null);

  const [docModalOpen, setDocModalOpen] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState<ProjectDocumentType>('boq');
  const [docFileName, setDocFileName] = useState('');
  const [docMimeType, setDocMimeType] = useState('application/pdf');
  const [docSizeBytes, setDocSizeBytes] = useState(0);
  const [docNotes, setDocNotes] = useState('');

  const partyMap = useMemo(() => new Map(parties.map((p) => [p.id, p])), [parties]);
  const invoiceMap = useMemo(() => new Map(allInvoices.map((i) => [i.id, i])), [allInvoices]);
  const expenseMap = useMemo(() => new Map(allExpenses.map((e) => [e.id, e])), [allExpenses]);
  const billMap = useMemo(() => new Map(allBills.map((b) => [b.id, b])), [allBills]);

  const getProjectCustomerLabel = useCallback(
    (proj: Project): string => {
      if (proj.partyId) {
        return partyMap.get(proj.partyId)?.displayName ?? 'Saved Customer';
      }
      if (proj.recipientSnapshot?.displayName) {
        return `${proj.recipientSnapshot.displayName} (One-Time)`;
      }
      return 'Internal Project';
    },
    [partyMap],
  );

  const loadWorkspaceData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        projRes,
        profRes,
        partiesRes,
        invRes,
        invLinksRes,
        expRes,
        expLinksRes,
        billsRes,
      ] = await Promise.all([
        repo.queryProjects(snapshot.business.id, {
          search,
          status: statusFilter,
          partyId: partyFilter,
          page,
          pageSize: 15,
        }),
        repo.getProjectProfitability(snapshot.business.id),
        repo.queryParties(snapshot.business.id, { role: 'all', status: 'all', pageSize: 300 }),
        repo.queryInvoices(snapshot.business.id, { pageSize: 300 }),
        repo.listProjectInvoices(snapshot.business.id),
        repo.queryExpenses(snapshot.business.id, { status: 'recorded', pageSize: 300 }),
        repo.listProjectExpenses(snapshot.business.id),
        repo.queryPurchaseBills(snapshot.business.id, { pageSize: 300 }),
      ]);

      const initialInvList = [...invRes.items];
      const loadedInvIds = new Set(initialInvList.map((i) => i.id));
      const missingLinkedInvIds = Array.from(
        new Set(invLinksRes.map((l) => l.invoiceId).filter((id) => !loadedInvIds.has(id))),
      );
      if (missingLinkedInvIds.length > 0) {
        const fetchedMissing = await Promise.all(
          missingLinkedInvIds.slice(0, 50).map((id) => repo.getInvoice(snapshot.business.id, id).catch(() => null)),
        );
        fetchedMissing.forEach((inv) => {
          if (inv) initialInvList.push(inv);
        });
      }

      const invBal = await repo.getInvoiceBalances(
        snapshot.business.id,
        initialInvList.map((i) => i.id),
      );

      setProjectsResult(projRes);
      setProfitabilityMap(profRes);
      setParties(partiesRes.items);
      setAllInvoices(initialInvList);
      setInvoiceBalances(invBal);
      setAllInvoiceLinks(invLinksRes);
      setAllExpenses(expRes.items);
      setAllExpenseLinks(expLinksRes);
      setAllBills(billsRes.items);

      setSelectedProjectId((prev) => {
        if (prev && projRes.items.some((p) => p.id === prev)) return prev;
        return projRes.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load projects.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, search, statusFilter, partyFilter, page]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const handledIntentRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigationIntent || handledIntentRef.current === navigationIntent.token) return;
    if (navigationIntent.action === 'create' && loading) return;
    handledIntentRef.current = navigationIntent.token;
    if (navigationIntent.action === 'create') {
      setEditingProject(null);
      setProjCode('');
      setProjName('');
      setProjCustomerMode('saved');
      setProjPartyId('');
      setProjPartyLabel('');
      setProjOneTimeName('');
      setProjOneTimeLegalName('');
      setProjOneTimePhone('');
      setProjOneTimeEmail('');
      setProjOneTimeAddress('');
      setProjOneTimeTaxId('');
      setProjFieldErrors({});
      setProjStatus('active');
      setProjStartDate(today);
      setProjTargetEndDate('');
      setProjActualEndDate('');
      setProjCurrency(baseCurrency);
      setProjRate('1');
      setProjContractValue('0');
      setProjContractDate('');
      setProjEstRev('0');
      setProjEstCost('0');
      setProjDesc('');
      setProjNotes('');
      setProjectModalOpen(true);
    } else if (navigationIntent.recordId) {
      setSelectedProjectId(navigationIntent.recordId);
      setDetailTab(
        navigationIntent.subTab === 'milestones' || navigationIntent.subTab === 'activity'
          ? navigationIntent.subTab
          : 'overview',
      );
    }
  }, [navigationIntent, loading, today, baseCurrency]);

  const loadSelectedProjectDetails = useCallback(async () => {
    if (!selectedProjectId) {
      setProjectCosts([]);
      setProjectDocuments([]);
      setProjectMilestones([]);
      setProjectMilestoneLinks([]);
      setProjectActivity([]);
      return;
    }
    try {
      const [costs, docs, ms, msLinks, activity] = await Promise.all([
        repo.listProjectCosts(snapshot.business.id, selectedProjectId),
        repo.listProjectDocuments(snapshot.business.id, selectedProjectId),
        repo.listProjectMilestones(snapshot.business.id, selectedProjectId),
        repo.listProjectMilestoneInvoices(snapshot.business.id, selectedProjectId),
        repo.getProjectActivity(snapshot.business.id, selectedProjectId),
      ]);
      setProjectCosts(costs);
      setProjectDocuments(docs);
      setProjectMilestones(ms);
      setProjectMilestoneLinks(msLinks);
      setProjectActivity(activity);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load project details.');
    }
  }, [repo, snapshot.business.id, selectedProjectId]);

  useEffect(() => {
    loadSelectedProjectDetails();
  }, [loadSelectedProjectDetails]);

  const selectedProject = useMemo(
    () => projectsResult?.items.find((p) => p.id === selectedProjectId) ?? null,
    [projectsResult, selectedProjectId],
  );

  const selectedSummary = selectedProject ? profitabilityMap[selectedProject.id] ?? null : null;

  const selectedInvoiceLinks = useMemo(
    () => allInvoiceLinks.filter((l) => l.projectId === selectedProjectId),
    [allInvoiceLinks, selectedProjectId],
  );

  const selectedExpenseLinks = useMemo(
    () => allExpenseLinks.filter((l) => l.projectId === selectedProjectId),
    [allExpenseLinks, selectedProjectId],
  );

  const linkedInvoiceIdsAnyProject = useMemo(
    () => new Set(allInvoiceLinks.map((l) => l.invoiceId)),
    [allInvoiceLinks],
  );

  const linkedExpenseIdsAnyProject = useMemo(
    () => new Set(allExpenseLinks.map((l) => l.expenseId)),
    [allExpenseLinks],
  );

  const kpiTotals = useMemo(() => {
    const items = projectsResult?.items ?? [];
    let estCost = new Decimal(0);
    let actCost = new Decimal(0);
    let revExTax = new Decimal(0);
    let cashCollected = new Decimal(0);
    let profit = new Decimal(0);
    let activeCount = 0;

    for (const p of items) {
      if (p.status === 'active' || p.status === 'planned') activeCount += 1;
      const sum = profitabilityMap[p.id];
      if (!sum) continue;
      estCost = estCost.plus(sum.estimatedCostBase || 0);
      actCost = actCost.plus(sum.actualCost || 0);
      revExTax = revExTax.plus(sum.revenueExTax || 0);
      cashCollected = cashCollected.plus(sum.cashCollected || 0);
      profit = profit.plus(sum.profit || 0);
    }

    return {
      activeCount,
      estCost: estCost.toString(),
      actCost: actCost.toString(),
      variance: estCost.minus(actCost).toString(),
      revExTax: revExTax.toString(),
      cashCollected: cashCollected.toString(),
      profit: profit.toString(),
    };
  }, [projectsResult, profitabilityMap]);

  const clearProjFieldError = (key: string) => {
    setProjFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const openCreateModal = () => {
    setEditingProject(null);
    setProjCode('');
    setProjName('');
    setProjCustomerMode('saved');
    setProjPartyId('');
    setProjPartyLabel('');
    setProjOneTimeName('');
    setProjOneTimeLegalName('');
    setProjOneTimePhone('');
    setProjOneTimeEmail('');
    setProjOneTimeAddress('');
    setProjOneTimeTaxId('');
    setProjFieldErrors({});
    setProjStatus('active');
    setProjStartDate(today);
    setProjTargetEndDate('');
    setProjActualEndDate('');
    setProjCurrency(baseCurrency);
    setProjRate('1');
    setProjContractValue('0');
    setProjContractDate('');
    setProjEstRev('0');
    setProjEstCost('0');
    setProjDesc('');
    setProjNotes('');
    setProjectModalOpen(true);
  };

  const openEditModal = (project: Project) => {
    setEditingProject(project);
    setProjCode(project.projectCode);
    setProjName(project.name);
    if (project.partyId) {
      setProjCustomerMode('saved');
      setProjPartyId(project.partyId);
      setProjPartyLabel(partyMap.get(project.partyId)?.displayName ?? '');
      setProjOneTimeName('');
      setProjOneTimeLegalName('');
      setProjOneTimePhone('');
      setProjOneTimeEmail('');
      setProjOneTimeAddress('');
      setProjOneTimeTaxId('');
    } else if (project.recipientSnapshot?.displayName) {
      setProjCustomerMode('one_time');
      setProjPartyId('');
      setProjPartyLabel('');
      setProjOneTimeName(project.recipientSnapshot.displayName ?? '');
      setProjOneTimeLegalName(project.recipientSnapshot.legalName ?? '');
      setProjOneTimePhone(project.recipientSnapshot.phone ?? '');
      setProjOneTimeEmail(project.recipientSnapshot.email ?? '');
      setProjOneTimeAddress(project.recipientSnapshot.billingAddress ?? '');
      setProjOneTimeTaxId(project.recipientSnapshot.taxId ?? '');
    } else {
      setProjCustomerMode('internal');
      setProjPartyId('');
      setProjPartyLabel('');
      setProjOneTimeName('');
      setProjOneTimeLegalName('');
      setProjOneTimePhone('');
      setProjOneTimeEmail('');
      setProjOneTimeAddress('');
      setProjOneTimeTaxId('');
    }
    setProjFieldErrors({});
    setProjStatus(project.status);
    setProjStartDate(project.startDate ?? '');
    setProjTargetEndDate(project.targetEndDate ?? '');
    setProjActualEndDate(project.actualEndDate ?? '');
    setProjCurrency(project.currency);
    setProjRate(project.exchangeRate);
    setProjContractValue(project.contractValue ?? '0');
    setProjContractDate(project.contractDate ?? '');
    setProjEstRev(project.estimatedRevenue);
    setProjEstCost(project.estimatedCost);
    setProjDesc(project.description ?? '');
    setProjNotes(project.notes ?? '');
    setProjectModalOpen(true);
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim()) {
      setError('Project name is required.');
      return;
    }
    const resolvedPartyId = projCustomerMode === 'saved' ? (projPartyId || null) : null;
    const resolvedRecipientSnapshot: OneTimeRecipientSnapshot | null =
      projCustomerMode === 'one_time'
        ? {
            displayName: projOneTimeName.trim(),
            legalName: projOneTimeLegalName.trim() || null,
            phone: projOneTimePhone.trim() || null,
            email: projOneTimeEmail.trim() || null,
            billingAddress: projOneTimeAddress.trim() || null,
            taxId: projOneTimeTaxId.trim() || null,
          }
        : null;

    const validation = validateProjectRecipient({
      customerMode: projCustomerMode,
      partyId: resolvedPartyId,
      recipientSnapshot: resolvedRecipientSnapshot,
    });
    if (!validation.isValid) {
      setProjFieldErrors(validation.fieldErrors);
      setError(validation.summaryErrors[0] ?? 'Check customer details.');
      return;
    }

    setProjFieldErrors({});
    setBusy(true);
    setError(null);
    try {
      const saved = await repo.saveProject(
        snapshot.business.id,
        {
          projectCode: projCode.trim() || undefined,
          name: projName.trim(),
          description: projDesc.trim() || null,
          partyId: resolvedPartyId,
          recipientSnapshot: resolvedRecipientSnapshot,
          status: projStatus,
          startDate: projStartDate || null,
          targetEndDate: projTargetEndDate || null,
          actualEndDate: projActualEndDate || null,
          currency: projCurrency,
          exchangeRate: projCurrency === baseCurrency ? '1' : projRate || '1',
          contractValue: projContractValue || '0',
          contractDate: projContractDate || null,
          estimatedRevenue: projEstRev || '0',
          estimatedCost: projEstCost || '0',
          notes: projNotes.trim() || null,
        },
        editingProject?.id,
      );
      setProjectModalOpen(false);
      setSelectedProjectId(saved.id);
      setNotice(`${editingProject ? 'Updated' : 'Created'} project ${saved.projectCode} · ${saved.name}.`);
      await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save project.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveProject = async () => {
    if (!archivingProject) return;
    setBusy(true);
    setError(null);
    try {
      await repo.deleteProject(snapshot.business.id, archivingProject.id);
      setNotice(`Archived project ${archivingProject.projectCode}.`);
      setArchivingProject(null);
      await Promise.all([loadWorkspaceData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to archive project.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProjectInvoice = (proj: Project) => {
    if (!onNavigate) return;
    onNavigate('invoices', {
      action: 'create',
      projectId: proj.id,
      preselectedPartyId: proj.partyId,
      preselectedRecipientSnapshot: proj.partyId ? null : proj.recipientSnapshot,
      preselectedCurrency: proj.currency,
      preselectedNotes: `Project Reference: ${proj.projectCode}`,
      sourceLabel: `${proj.projectCode} · ${proj.name}`,
      token: Date.now(),
    });
  };

  const handleLinkInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !invoiceToLink) return;
    if (linkedInvoiceIdsAnyProject.has(invoiceToLink)) {
      setError('This invoice is already linked to a project. Unlink it from its current project before linking it here.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.linkProjectInvoice(
        snapshot.business.id,
        selectedProject.id,
        invoiceToLink,
        invoiceLinkNotes.trim() || undefined,
      );
      setInvoiceToLink('');
      setInvoiceToLinkLabel('');
      setInvoiceLinkNotes('');
      setNotice(`Linked invoice to ${selectedProject.projectCode}.`);
      await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link invoice.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmUnlinkInvoice = async () => {
    if (!selectedProject || !unlinkingInvoice) return;
    setBusy(true);
    setError(null);
    try {
      await repo.unlinkProjectInvoice(snapshot.business.id, selectedProject.id, unlinkingInvoice.id);
      setNotice(`Unlinked ${unlinkingInvoice.documentNumber || 'draft invoice'} from ${selectedProject.projectCode}. The invoice record remains unchanged.`);
      setUnlinkingInvoice(null);
      await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink invoice.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject) return;
    if (!costDesc.trim()) {
      setError('Cost description is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.recordProjectCost(snapshot.business.id, {
        projectId: selectedProject.id,
        costCategory,
        costDate,
        description: costDesc.trim(),
        partyId: costPartyId || null,
        purchaseBillId: costBillId || null,
        referenceNo: costRef.trim() || null,
        transactionCurrency: costCurrency,
        exchangeRate: costCurrency === baseCurrency ? '1' : costRate || '1',
        amount: costAmount || '0',
      });
      setCostModalOpen(false);
      setCostDesc('');
      setCostRef('');
      setCostAmount('0');
      setCostPartyId('');
      setCostPartyLabel('');
      setCostBillId('');
      setCostBillLabel('');
      setNotice(`Recorded ${formatCostCategory(costCategory)} cost on ${selectedProject.projectCode}.`);
      await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record project cost.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidingCost) return;
    if (!voidCostReason.trim()) {
      setError('Void reason is required for the audit trail.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.voidProjectCost(snapshot.business.id, voidingCost.id, voidCostReason.trim());
      setVoidingCost(null);
      setVoidCostReason('');
      setNotice('Voided project cost entry.');
      await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void project cost.');
    } finally {
      setBusy(false);
    }
  };

  const handleLinkExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !expenseToLink) return;
    setBusy(true);
    setError(null);
    try {
      await repo.linkProjectExpense(
        snapshot.business.id,
        selectedProject.id,
        expenseToLink,
        expenseLinkNotes.trim() || undefined,
      );
      setExpenseToLink('');
      setExpenseLinkNotes('');
      setNotice('Linked operating expense to project.');
      await Promise.all([loadWorkspaceData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link expense.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlinkExpense = async (expenseId: string) => {
    if (!selectedProject) return;
    setBusy(true);
    setError(null);
    try {
      await repo.unlinkProjectExpense(snapshot.business.id, selectedProject.id, expenseId);
      setNotice('Unlinked operating expense from project.');
      await Promise.all([loadWorkspaceData(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink expense.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject) return;
    if (!docTitle.trim()) {
      setError('Document title is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.addProjectDocument(snapshot.business.id, {
        projectId: selectedProject.id,
        title: docTitle.trim(),
        documentType: docType,
        fileName: docFileName.trim() || `${docTitle.trim().toLowerCase().replace(/\s+/g, '-')}.pdf`,
        mimeType: docMimeType || 'application/pdf',
        fileSizeBytes: docSizeBytes,
        notes: docNotes.trim() || null,
      });
      setDocModalOpen(false);
      setDocTitle('');
      setDocFileName('');
      setDocSizeBytes(0);
      setDocNotes('');
      setNotice('Attached project document record.');
      await Promise.all([loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add project document.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    setBusy(true);
    setError(null);
    try {
      await repo.deleteProjectDocument(snapshot.business.id, docId);
      setNotice('Removed project document record.');
      await Promise.all([loadSelectedProjectDetails(), onRefreshSnapshot()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove project document.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    const items = projectsResult?.items ?? [];
    exportRowsToCsv(
      `${snapshot.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-projects.csv`,
      [
        'Project Code',
        'Project Name',
        'Customer',
        'Status',
        `Estimated Revenue (${baseCurrency})`,
        `Estimated Cost (${baseCurrency})`,
        `Actual Cost (${baseCurrency})`,
        `Cost Variance (${baseCurrency})`,
        `Revenue Ex-Tax (${baseCurrency})`,
        `Cash Collected (${baseCurrency})`,
        `Profit (${baseCurrency})`,
        'Margin %',
      ],
      items.map((p) => {
        const s = profitabilityMap[p.id];
        return [
          p.projectCode,
          p.name,
          getProjectCustomerLabel(p),
          formatProjectStatus(p.status),
          s?.estimatedRevenueBase ?? '0',
          s?.estimatedCostBase ?? '0',
          s?.actualCost ?? '0',
          s?.costVariance ?? '0',
          s?.revenueExTax ?? '0',
          s?.cashCollected ?? '0',
          s?.profit ?? '0',
          s?.profitMarginPercent ?? '0.00',
        ];
      }),
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Projects &amp; Job Costing
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Track estimated vs. actual costs, multi-invoice billing, categorized job expenses, and profitability in {baseCurrency}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!projectsResult?.items.length}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            disabled={!projectsEnabled}
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            New Project
          </button>
        </div>
      </div>

      {!projectsEnabled ? (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/60 px-4 py-3 text-xs text-amber-900 dark:text-amber-100 flex items-center gap-2">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            The <strong>Projects</strong> module is disabled for this business. Historical records remain readable, while creating projects, linking invoices/expenses, and recording project costs are blocked until re-enabled in Settings.
          </span>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      ) : null}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Ex-Tax Invoiced Revenue</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {formatCurrency(kpiTotals.revExTax, baseCurrency, currencyOpts)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
            Cash collected: {formatCurrency(kpiTotals.cashCollected, baseCurrency, currencyOpts)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Actual vs. Estimated Cost</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {formatCurrency(kpiTotals.actCost, baseCurrency, currencyOpts)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
            Budget: {formatCurrency(kpiTotals.estCost, baseCurrency, currencyOpts)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Net Project Profit (Ex-Tax)</div>
          <div
            className={`mt-1.5 text-lg font-semibold tabular-nums-mono ${
              new Decimal(kpiTotals.profit).gte(0)
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {formatCurrency(kpiTotals.profit, baseCurrency, currencyOpts)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
            Variance (Est − Act): {formatCurrency(kpiTotals.variance, baseCurrency, currencyOpts)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Portfolio Volume</div>
          <div className="mt-1.5 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
            {projectsResult ? `${projectsResult.total} projects` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums-mono">
            {kpiTotals.activeCount} active or planned on page
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by project code, name, or description..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by project status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as ProjectStatus | 'all');
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="all">All Statuses</option>
          {PROJECT_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <div className="w-56">
          <SearchableRecordPicker
            value={partyFilter === 'all' ? '' : partyFilter}
            selectedLabel={partyFilter === 'all' ? 'All Customers' : partyFilterLabel || partyMap.get(partyFilter)?.displayName || 'Customer'}
            placeholder="All Customers"
            searchPlaceholder="Search saved customers..."
            emptyText="No customers match."
            allowClear
            clearLabel="All Customers"
            ariaLabel="Filter by customer"
            onChange={(id, opt) => {
              setPartyFilter(id || 'all');
              setPartyFilterLabel(opt?.label ?? '');
              setPage(1);
            }}
            onSearch={async (q, p) => {
              const res = await repo.queryParties(snapshot.business.id, {
                role: 'customer',
                status: 'all',
                search: q || undefined,
                page: p,
                pageSize: 20,
              });
              return {
                items: res.items.map((c) => ({
                  id: c.id,
                  label: c.displayName,
                  sublabel: c.email || c.phone || c.taxId || undefined,
                })),
                total: res.total,
                page: res.page,
                totalPages: res.totalPages,
              };
            }}
          />
        </div>
      </div>

      {/* Master List Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium">Project</th>
                <th className="px-4 py-3 font-medium">Customer</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium text-right">Est. Cost</th>
                <th className="px-4 py-3 font-medium text-right">Actual Cost</th>
                <th className="px-4 py-3 font-medium text-right">Rev. Ex-Tax</th>
                <th className="px-4 py-3 font-medium text-right">Collected</th>
                <th className="px-4 py-3 font-medium text-right">Profit &amp; Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Loading projects...
                  </td>
                </tr>
              ) : !projectsResult || projectsResult.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                    No projects found. Create a project to link customer invoices, track job costs, and calculate profitability.
                  </td>
                </tr>
              ) : (
                projectsResult.items.map((proj) => {
                  const sum = profitabilityMap[proj.id];
                  const isSelected = proj.id === selectedProjectId;
                  const custName = getProjectCustomerLabel(proj);
                  const profitPos = sum ? new Decimal(sum.profit).gte(0) : true;
                  return (
                    <tr
                      key={proj.id}
                      onClick={() => setSelectedProjectId(proj.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-blue-50/70 dark:bg-blue-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {proj.projectCode} · {proj.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums-mono">
                          {proj.startDate || 'No start'} → {proj.targetEndDate || 'Open target'} · {sum?.linkedInvoiceCount ?? 0} linked invoices
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{custName}</td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300">{formatProjectStatus(proj.status)}</td>
                      <td className="px-4 py-3 text-right tabular-nums-mono text-slate-700 dark:text-slate-300">
                        {sum ? formatCurrency(sum.estimatedCostBase, baseCurrency, currencyOpts) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums-mono text-slate-900 dark:text-slate-100 font-medium">
                        {sum ? formatCurrency(sum.actualCost, baseCurrency, currencyOpts) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums-mono text-slate-900 dark:text-slate-100 font-medium">
                        {sum ? formatCurrency(sum.revenueExTax, baseCurrency, currencyOpts) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                        {sum ? formatCurrency(sum.cashCollected, baseCurrency, currencyOpts) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums-mono">
                        <div className={`font-semibold ${profitPos ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                          {sum ? formatCurrency(sum.profit, baseCurrency, currencyOpts) : '—'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {sum ? `${sum.profitMarginPercent}% margin` : ''}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {projectsResult && projectsResult.totalPages > 1 ? (
          <div className="flex items-center justify-between px-4 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500">
            <span className="tabular-nums-mono">
              Page {projectsResult.page} of {projectsResult.totalPages} ({projectsResult.total} total)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= projectsResult.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Selected Project Detail Workspace */}
      {selectedProject && selectedSummary ? (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Briefcase className="h-4 w-4 text-slate-500" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {selectedProject.projectCode} · {selectedProject.name}
                </h2>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Customer: {getProjectCustomerLabel(selectedProject)} · Status: {formatProjectStatus(selectedProject.status)} · Budget Currency: {selectedProject.currency}
              </div>
              {!selectedProject.partyId && selectedProject.recipientSnapshot ? (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5">
                  {selectedProject.recipientSnapshot.legalName ? (
                    <span>Legal: {selectedProject.recipientSnapshot.legalName}</span>
                  ) : null}
                  {selectedProject.recipientSnapshot.phone ? (
                    <span>Phone: {selectedProject.recipientSnapshot.phone}</span>
                  ) : null}
                  {selectedProject.recipientSnapshot.email ? (
                    <span>Email: {selectedProject.recipientSnapshot.email}</span>
                  ) : null}
                  {selectedProject.recipientSnapshot.taxId ? (
                    <span>Tax ID: {selectedProject.recipientSnapshot.taxId}</span>
                  ) : null}
                  {selectedProject.recipientSnapshot.billingAddress ? (
                    <span>Address: {selectedProject.recipientSnapshot.billingAddress}</span>
                  ) : null}
                </div>
              ) : null}
              {selectedProject.description ? (
                <p className="text-xs text-slate-600 dark:text-slate-300 pt-1">{selectedProject.description}</p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onNavigate ? (
                <button
                  type="button"
                  disabled={!projectsEnabled}
                  onClick={() => handleCreateProjectInvoice(selectedProject)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Invoice
                </button>
              ) : null}
              <button
                type="button"
                disabled={!projectsEnabled}
                onClick={() => openEditModal(selectedProject)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit Project
              </button>
              <button
                type="button"
                disabled={!projectsEnabled}
                onClick={() => setArchivingProject(selectedProject)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-50"
              >
                <Archive className="h-3.5 w-3.5" />
                Archive
              </button>
            </div>
          </div>

          {/* Detail Tabs */}
          <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
            {(
              [
                { id: 'overview', label: 'Overview & Profitability' },
                { id: 'milestones', label: `Billing Schedule (${projectMilestones.length})` },
                { id: 'invoices', label: `Linked Invoices (${selectedInvoiceLinks.length})` },
                { id: 'costs', label: `Direct Costs (${projectCosts.filter((c) => c.status === 'recorded').length})` },
                { id: 'expenses', label: `Expenses (${selectedExpenseLinks.length}) & Docs (${projectDocuments.length})` },
                { id: 'activity', label: `Activity (${projectActivity.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDetailTab(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  detailTab === tab.id
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab 1: Overview & Profitability */}
          {detailTab === 'overview' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-6 space-y-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Contract, Billing &amp; Cash Collection (Ex-Tax Profitability Basis)
                </h3>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  <div className="flex justify-between px-4 py-2.5 bg-blue-50/40 dark:bg-blue-950/20">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      Agreed Contract Value
                      {selectedProject.contractDate ? (
                        <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                          ({selectedProject.contractDate})
                        </span>
                      ) : null}
                    </span>
                    <span className="tabular-nums-mono font-semibold text-slate-900 dark:text-slate-100">
                      {formatCurrency(
                        selectedSummary.contractValueBase ?? selectedProject.contractValue ?? '0',
                        baseCurrency,
                        currencyOpts,
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">
                      Unbilled Contract Value
                      <span className="ml-1 text-[10px] text-slate-400">(not earned revenue)</span>
                    </span>
                    <span className="tabular-nums-mono font-medium text-slate-700 dark:text-slate-300">
                      {formatCurrency(
                        selectedSummary.unbilledContractValue ?? '0',
                        baseCurrency,
                        currencyOpts,
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">Estimated Revenue (Budget)</span>
                    <span className="tabular-nums-mono font-medium">
                      {formatCurrency(selectedSummary.estimatedRevenueBase, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">Invoiced Revenue (Ex-Tax)</span>
                    <span className="tabular-nums-mono font-semibold text-slate-900 dark:text-slate-100">
                      {formatCurrency(selectedSummary.revenueExTax, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">Invoiced Tax Total</span>
                    <span className="tabular-nums-mono text-slate-600 dark:text-slate-300">
                      {formatCurrency(selectedSummary.invoicedTaxTotal, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">Invoiced Gross Total</span>
                    <span className="tabular-nums-mono font-medium">
                      {formatCurrency(selectedSummary.invoicedGrossTotal, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5 bg-slate-50/70 dark:bg-slate-950/40">
                    <span className="text-slate-600 dark:text-slate-400">Cash Collected (Net Customer Payments)</span>
                    <span className="tabular-nums-mono font-medium text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(selectedSummary.cashCollected, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5 bg-slate-50/70 dark:bg-slate-950/40">
                    <span className="text-slate-600 dark:text-slate-400">Outstanding Receivable Due</span>
                    <span className="tabular-nums-mono font-medium text-amber-700 dark:text-amber-400">
                      {formatCurrency(selectedSummary.receivableDue, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  {projectMilestones.length > 0 ? (
                    <div className="flex justify-between items-center px-4 py-2.5">
                      <span className="text-slate-600 dark:text-slate-400">
                        Billing Schedule ({projectMilestones.length} milestones)
                      </span>
                      <button
                        type="button"
                        onClick={() => setDetailTab('milestones')}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Manage Schedule →
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="lg:col-span-6 space-y-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Cost Breakdown &amp; Estimated vs. Actual Variance
                </h3>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Materials</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.materialsCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Installation</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.installationCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Carriage &amp; Freight</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.carriageCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Labour &amp; Subcontract</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.labourCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Other Direct Costs</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.otherCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2">
                    <span className="text-slate-600 dark:text-slate-400">Linked General Expenses</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.linkedExpensesTotal, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5 font-semibold bg-slate-50/70 dark:bg-slate-950/40">
                    <span>Actual Cost vs. Estimated ({formatCurrency(selectedSummary.estimatedCostBase, baseCurrency, currencyOpts)})</span>
                    <span className="tabular-nums-mono">{formatCurrency(selectedSummary.actualCost, baseCurrency, currencyOpts)}</span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600 dark:text-slate-400">Cost Variance (Estimated − Actual)</span>
                    <span
                      className={`tabular-nums-mono font-semibold ${
                        new Decimal(selectedSummary.costVariance).gte(0)
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {formatCurrency(selectedSummary.costVariance, baseCurrency, currencyOpts)}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-3 font-semibold text-sm">
                    <span>Project Net Profit &amp; Margin</span>
                    <span
                      className={`tabular-nums-mono ${
                        new Decimal(selectedSummary.profit).gte(0)
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {formatCurrency(selectedSummary.profit, baseCurrency, currencyOpts)} ({selectedSummary.profitMarginPercent}%)
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* Tab: Optional Billing Schedule */}
          {detailTab === 'milestones' ? (
            <ProjectBillingScheduleTab
              repo={repo}
              snapshot={snapshot}
              project={selectedProject}
              milestones={projectMilestones}
              milestoneLinks={projectMilestoneLinks}
              allProjectInvoiceLinks={allInvoiceLinks}
              allInvoices={allInvoices}
              invoiceBalances={invoiceBalances}
              projectsEnabled={projectsEnabled}
              onChanged={async () => {
                await Promise.all([loadWorkspaceData(), loadSelectedProjectDetails(), onRefreshSnapshot()]);
              }}
              onNavigate={onNavigate}
              onError={setError}
              onNotice={setNotice}
            />
          ) : null}

          {/* Tab: Activity Timeline */}
          {detailTab === 'activity' ? (
            <div className="space-y-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Chronological Project Activity
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sourced strictly from saved project records, milestones, invoices, customer payments, refunds, direct costs, expenses, attachments, and audit logs.
                </p>
              </div>
              <ProjectActivityTimeline events={projectActivity} currencyOpts={currencyOpts} />
            </div>
          ) : null}

          {/* Tab 2: Linked Invoices */}
          {detailTab === 'invoices' ? (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Create a new invoice prefilled for {selectedProject.projectCode} (no milestone required), or link an existing unassigned invoice below. Linking never alters invoice totals, taxes, snapshots, or payments.
                </p>
                {onNavigate ? (
                  <button
                    type="button"
                    disabled={!projectsEnabled}
                    onClick={() => handleCreateProjectInvoice(selectedProject)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create Invoice
                  </button>
                ) : null}
              </div>

              <form onSubmit={handleLinkInvoice} className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3">
                <div className="flex-1 min-w-[240px]">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Link Unassigned Invoice to {selectedProject.projectCode}
                  </label>
                  <SearchableRecordPicker
                    value={invoiceToLink}
                    selectedLabel={invoiceToLinkLabel}
                    disabled={!projectsEnabled || busy}
                    placeholder="Search & select an invoice..."
                    searchPlaceholder="Search invoice number, recipient, or notes..."
                    emptyText="No unassigned invoices match."
                    allowClear
                    onChange={(id, opt) => {
                      setInvoiceToLink(id);
                      setInvoiceToLinkLabel(opt?.label ?? '');
                    }}
                    onSearch={async (q, p) => {
                      const res = await repo.queryInvoices(snapshot.business.id, {
                        search: q || undefined,
                        page: p,
                        pageSize: 20,
                      });
                      const items: PickerOption[] = res.items
                        .filter((inv) => inv.status !== 'cancelled' && !linkedInvoiceIdsAnyProject.has(inv.id))
                        .map((inv) => {
                          const recName =
                            (inv.partyId ? partyMap.get(inv.partyId)?.displayName : null) ||
                            inv.partySnapshot?.displayName ||
                            inv.recipientSnapshot?.displayName ||
                            'Recipient';
                          return {
                            id: inv.id,
                            label: `${inv.documentNumber || 'Draft'} · ${recName}`,
                            sublabel: `${inv.transactionCurrency} ${inv.grandTotal} · ${inv.status}`,
                          };
                        });
                      return { items, total: res.total, page: res.page, totalPages: res.totalPages };
                    }}
                  />
                </div>
                <div className="w-56">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Milestone / Link Note (optional)
                  </label>
                  <input
                    type="text"
                    value={invoiceLinkNotes}
                    onChange={(e) => setInvoiceLinkNotes(e.target.value)}
                    disabled={!projectsEnabled || busy}
                    placeholder="e.g. Phase 1 milestone"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!projectsEnabled || !invoiceToLink || busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Link Invoice
                </button>
              </form>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Invoice</th>
                      <th className="px-4 py-2.5 font-medium">Date</th>
                      <th className="px-4 py-2.5 font-medium">Recipient</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Subtotal Ex-Tax</th>
                      <th className="px-4 py-2.5 font-medium text-right">Gross Total</th>
                      <th className="px-4 py-2.5 font-medium text-right">Paid / Due</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {selectedInvoiceLinks.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                          No invoices linked to this project yet.
                        </td>
                      </tr>
                    ) : (
                      selectedInvoiceLinks.map((link) => {
                        const inv = invoiceMap.get(link.invoiceId);
                        if (!inv) return null;
                        const bal = invoiceBalances[inv.id];
                        const recName =
                          (inv.partyId ? partyMap.get(inv.partyId)?.displayName : null) ||
                          inv.partySnapshot?.displayName ||
                          inv.recipientSnapshot?.displayName ||
                          'Recipient';
                        return (
                          <tr key={link.id}>
                            <td className="px-4 py-2.5 font-medium">
                              <div className="flex items-center gap-1.5">
                                <FileSpreadsheet className="h-3.5 w-3.5 text-slate-400" />
                                <span>{inv.documentNumber || 'Draft Invoice'}</span>
                              </div>
                              {link.notes ? <div className="text-[11px] text-slate-500 mt-0.5">{link.notes}</div> : null}
                            </td>
                            <td className="px-4 py-2.5 tabular-nums-mono">{inv.issueDate}</td>
                            <td className="px-4 py-2.5">{recName}</td>
                            <td className="px-4 py-2.5">
                              {inv.status} · {bal?.paymentStatus ?? 'unpaid'}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">
                              {formatCurrency(inv.subtotal, inv.transactionCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                              {formatCurrency(inv.grandTotal, inv.transactionCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">
                              <div>Paid: {formatCurrency(bal?.netAmountPaid ?? '0', inv.transactionCurrency, currencyOpts)}</div>
                              <div className="text-[11px] text-slate-500">
                                Due: {formatCurrency(bal?.balanceDue ?? inv.grandTotal, inv.transactionCurrency, currencyOpts)}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                {onNavigate ? (
                                  <button
                                    type="button"
                                    title="Open in Invoices"
                                    onClick={() => onNavigate('invoices', { recordId: inv.id, token: Date.now() })}
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    Open
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  title="View A4 / Print"
                                  onClick={() => setPreviewInvoice(inv)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <Eye className="h-3 w-3" />
                                  View A4
                                </button>
                                <button
                                  type="button"
                                  disabled={!projectsEnabled || busy}
                                  onClick={() => setUnlinkingInvoice(inv)}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40"
                                >
                                  <Unlink className="h-3 w-3" />
                                  Unlink
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {/* Tab 3: Direct Project Costs */}
          {detailTab === 'costs' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Categorized direct job costs are immutable financial entries. Use Void with an audit reason to reverse an incorrect entry.
                </p>
                <button
                  type="button"
                  disabled={!projectsEnabled}
                  onClick={() => {
                    setCostPartyId('');
                    setCostPartyLabel('');
                    setCostBillId('');
                    setCostBillLabel('');
                    setCostCurrency(baseCurrency);
                    setCostRate('1');
                    setCostDate(today);
                    setCostModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Record Cost
                </button>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Date</th>
                      <th className="px-4 py-2.5 font-medium">Category</th>
                      <th className="px-4 py-2.5 font-medium">Description &amp; Reference</th>
                      <th className="px-4 py-2.5 font-medium">Vendor / Bill</th>
                      <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                      <th className="px-4 py-2.5 font-medium text-right">Base ({baseCurrency})</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {projectCosts.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                          No direct costs recorded for this project yet.
                        </td>
                      </tr>
                    ) : (
                      projectCosts.map((cost) => {
                        const vendorName = cost.partyId ? partyMap.get(cost.partyId)?.displayName : null;
                        const billDoc = cost.purchaseBillId ? billMap.get(cost.purchaseBillId)?.documentNumber : null;
                        const isVoided = cost.status === 'voided';
                        return (
                          <tr key={cost.id} className={isVoided ? 'opacity-60' : undefined}>
                            <td className="px-4 py-2.5 tabular-nums-mono">{cost.costDate}</td>
                            <td className="px-4 py-2.5">{formatCostCategory(cost.costCategory)}</td>
                            <td className="px-4 py-2.5">
                              <div className={isVoided ? 'line-through' : 'font-medium text-slate-900 dark:text-slate-100'}>
                                {cost.description}
                              </div>
                              {cost.referenceNo ? (
                                <div className="text-[11px] text-slate-500">Ref: {cost.referenceNo}</div>
                              ) : null}
                              {isVoided && cost.voidReason ? (
                                <div className="text-[11px] text-red-600 dark:text-red-400">Voided: {cost.voidReason}</div>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                              {vendorName || '—'}
                              {billDoc ? <div className="text-[11px] text-slate-500">{billDoc}</div> : null}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono">
                              {formatCurrency(cost.amount, cost.transactionCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums-mono font-medium">
                              {formatCurrency(cost.baseAmount, baseCurrency, currencyOpts)}
                            </td>
                            <td className="px-4 py-2.5">{isVoided ? 'Voided' : 'Recorded'}</td>
                            <td className="px-4 py-2.5 text-right">
                              {!isVoided ? (
                                <button
                                  type="button"
                                  disabled={!projectsEnabled || busy}
                                  onClick={() => {
                                    setVoidingCost(cost);
                                    setVoidCostReason('');
                                  }}
                                  className="text-xs text-red-600 dark:text-red-400 hover:underline disabled:opacity-40"
                                >
                                  Void
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {/* Tab 4: Linked Expenses & Project Documents */}
          {detailTab === 'expenses' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Linked Operating Expenses */}
              <div className="lg:col-span-7 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Linked Operating Expenses
                </h3>
                <form onSubmit={handleLinkExpense} className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3">
                  <div className="flex-1 min-w-[220px]">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Link Recorded Expense
                    </label>
                    <SearchableRecordPicker
                      value={expenseToLink}
                      selectedLabel={expenseToLinkLabel}
                      disabled={!projectsEnabled || busy}
                      placeholder="Search & select expense..."
                      searchPlaceholder="Search expense number, description, vendor..."
                      emptyText="No unlinked recorded expenses match."
                      allowClear
                      onChange={(id, opt) => {
                        setExpenseToLink(id);
                        setExpenseToLinkLabel(opt?.label ?? '');
                      }}
                      onSearch={async (q, p) => {
                        const res = await repo.queryExpenses(snapshot.business.id, {
                          status: 'recorded',
                          search: q || undefined,
                          page: p,
                          pageSize: 20,
                        });
                        const items: PickerOption[] = res.items
                          .filter((exp) => exp.status === 'recorded' && !linkedExpenseIdsAnyProject.has(exp.id))
                          .map((exp) => ({
                            id: exp.id,
                            label: `${exp.documentNumber} · ${exp.description}`,
                            sublabel: `${exp.expenseDate} · ${exp.transactionCurrency} ${exp.totalAmount}`,
                          }));
                        return { items, total: res.total, page: res.page, totalPages: res.totalPages };
                      }}
                    />
                  </div>
                  <input
                    type="text"
                    value={expenseLinkNotes}
                    onChange={(e) => setExpenseLinkNotes(e.target.value)}
                    disabled={!projectsEnabled || busy}
                    placeholder="Allocation note"
                    className="w-40 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!projectsEnabled || !expenseToLink || busy}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Link
                  </button>
                </form>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {selectedExpenseLinks.length === 0 ? (
                    <div className="p-4 text-center text-slate-500">No general expenses linked to this project.</div>
                  ) : (
                    selectedExpenseLinks.map((link) => {
                      const exp = expenseMap.get(link.expenseId);
                      if (!exp) return null;
                      return (
                        <div key={link.id} className="p-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                              <Receipt className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">{exp.documentNumber} · {exp.description}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums-mono">
                              {exp.expenseDate} · Base {formatCurrency(exp.baseTotalAmount, baseCurrency, currencyOpts)}
                              {link.notes ? ` · ${link.notes}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!projectsEnabled || busy}
                            onClick={() => handleUnlinkExpense(exp.id)}
                            className="text-xs text-red-600 dark:text-red-400 hover:underline shrink-0 disabled:opacity-40"
                          >
                            Unlink
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Project Documents Metadata */}
              <div className="lg:col-span-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Project Documents
                  </h3>
                  <button
                    type="button"
                    disabled={!projectsEnabled}
                    onClick={() => setDocModalOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    <Paperclip className="h-3 w-3" />
                    Attach
                  </button>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {projectDocuments.length === 0 ? (
                    <div className="p-4 text-center text-slate-500">No project documents attached yet.</div>
                  ) : (
                    projectDocuments.map((doc) => (
                      <div key={doc.id} className="p-3 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                            <FileText className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{doc.title}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatDocType(doc.documentType)} · {doc.fileName} ({Math.max(1, Math.round(doc.fileSizeBytes / 1024))} KB)
                          </div>
                          {doc.notes ? <div className="text-[11px] text-slate-500 mt-0.5">{doc.notes}</div> : null}
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete ${doc.title}`}
                          disabled={!projectsEnabled || busy}
                          onClick={() => handleDeleteDocument(doc.id)}
                          className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Create / Edit Project Modal */}
      {projectModalOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveProject}
            className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 my-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingProject ? `Edit Project ${editingProject.projectCode}` : 'New Project'}
              </h2>
              <button type="button" onClick={() => setProjectModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Project Code (leave blank for auto)
                </label>
                <input
                  type="text"
                  value={projCode}
                  onChange={(e) => setProjCode(e.target.value)}
                  placeholder="PRJ-0002"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Status</label>
                <select
                  value={projStatus}
                  onChange={(e) => setProjStatus(e.target.value as ProjectStatus)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  {PROJECT_STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Project Name *</label>
                <input
                  type="text"
                  required
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  placeholder="Warehouse Mezzanine Fit-Out"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Project Customer</div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Choose a saved customer, enter one-time contact details, or mark this as an internal project.
                    </p>
                  </div>
                  <div className="inline-flex flex-wrap rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px]">
                    {(
                      [
                        { key: 'saved', label: 'Saved Customer', icon: UserCheck },
                        { key: 'one_time', label: 'One-Time Customer', icon: UserPlus },
                        { key: 'internal', label: 'Internal Project', icon: Building2 },
                      ] as const
                    ).map(({ key, label, icon: Icon }) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setProjCustomerMode(key);
                          clearProjFieldError('partyId');
                          clearProjFieldError('recipientDisplayName');
                          clearProjFieldError('recipientEmail');
                        }}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 font-medium transition-colors ${
                          projCustomerMode === key
                            ? 'bg-slate-900 dark:bg-blue-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {projCustomerMode === 'saved' ? (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Saved Customer *
                    </label>
                    <SearchableRecordPicker
                      value={projPartyId}
                      selectedLabel={projPartyLabel || partyMap.get(projPartyId)?.displayName || null}
                      placeholder="Choose customer..."
                      searchPlaceholder="Search saved customers by name, email, or phone..."
                      emptyText="No saved customers match your search."
                      error={projFieldErrors.partyId}
                      onChange={(id, opt) => {
                        setProjPartyId(id);
                        setProjPartyLabel(opt?.label ?? '');
                        clearProjFieldError('partyId');
                      }}
                      onSearch={async (q, p) => {
                        const res = await repo.queryParties(snapshot.business.id, {
                          role: 'customer',
                          status: 'active',
                          search: q || undefined,
                          page: p,
                          pageSize: 20,
                        });
                        return {
                          items: res.items.map((c) => ({
                            id: c.id,
                            label: c.displayName,
                            sublabel: [c.taxId ? `Tax ID: ${c.taxId}` : '', c.email || '', c.phone || ''].filter(Boolean).join(' · ') || undefined,
                          })),
                          total: res.total,
                          page: res.page,
                          totalPages: res.totalPages,
                        };
                      }}
                    />
                  </div>
                ) : null}

                {projCustomerMode === 'one_time' ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Display Name *
                        </label>
                        <input
                          type="text"
                          value={projOneTimeName}
                          onChange={(e) => {
                            setProjOneTimeName(e.target.value);
                            clearProjFieldError('recipientDisplayName');
                          }}
                          placeholder="e.g., Horizon Event Planners"
                          className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 ${
                            projFieldErrors.recipientDisplayName
                              ? 'border-red-500 dark:border-red-500'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        />
                        {projFieldErrors.recipientDisplayName ? (
                          <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                            {projFieldErrors.recipientDisplayName}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Legal Name (optional)
                        </label>
                        <input
                          type="text"
                          value={projOneTimeLegalName}
                          onChange={(e) => setProjOneTimeLegalName(e.target.value)}
                          placeholder="Registered or company name"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Phone
                        </label>
                        <input
                          type="text"
                          value={projOneTimePhone}
                          onChange={(e) => setProjOneTimePhone(e.target.value)}
                          placeholder="+1 555 0100"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Email
                        </label>
                        <input
                          type="email"
                          value={projOneTimeEmail}
                          onChange={(e) => {
                            setProjOneTimeEmail(e.target.value);
                            clearProjFieldError('recipientEmail');
                          }}
                          placeholder="contact@example.com"
                          className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 ${
                            projFieldErrors.recipientEmail
                              ? 'border-red-500 dark:border-red-500'
                              : 'border-slate-200 dark:border-slate-700'
                          }`}
                        />
                        {projFieldErrors.recipientEmail ? (
                          <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                            {projFieldErrors.recipientEmail}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Tax ID
                        </label>
                        <input
                          type="text"
                          value={projOneTimeTaxId}
                          onChange={(e) => setProjOneTimeTaxId(e.target.value)}
                          placeholder="VAT / NTN / EIN (optional)"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Billing Address
                        </label>
                        <input
                          type="text"
                          value={projOneTimeAddress}
                          onChange={(e) => setProjOneTimeAddress(e.target.value)}
                          placeholder="Street, city, postal code"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Stored on this project only—no permanent customer record is created.
                    </p>
                  </div>
                ) : null}

                {projCustomerMode === 'internal' ? (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Internal project with no external customer. Costs, expenses, and internal budgets remain tracked independently.
                  </p>
                ) : null}

                {editingProject ? (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Editing project customer details never alters snapshots on previously issued invoices.
                  </p>
                ) : null}
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Start Date</label>
                <input
                  type="date"
                  value={projStartDate}
                  onChange={(e) => setProjStartDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Target Completion</label>
                <input
                  type="date"
                  value={projTargetEndDate}
                  onChange={(e) => setProjTargetEndDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Budget Currency</label>
                <select
                  value={projCurrency}
                  onChange={(e) => {
                    const next = e.target.value;
                    setProjCurrency(next);
                    if (next === baseCurrency) setProjRate('1');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Exchange Rate to {baseCurrency}
                </label>
                <input
                  type="number"
                  step="0.000001"
                  min="0.000001"
                  disabled={projCurrency === baseCurrency}
                  value={projCurrency === baseCurrency ? '1' : projRate}
                  onChange={(e) => setProjRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Contract / Agreed Value ({projCurrency})
                </label>
                <input
                  type="number"
                  min="0"
                  step={String(10 ** -getEffectiveDecimalPlaces(projCurrency, snapshot.settings.decimalPlacesOverride))}
                  value={projContractValue}
                  onChange={(e) => setProjContractValue(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Contract Date (optional)
                </label>
                <input
                  type="date"
                  value={projContractDate}
                  onChange={(e) => setProjContractDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Estimated Revenue ({projCurrency})
                </label>
                <input
                  type="number"
                  min="0"
                  step={String(10 ** -getEffectiveDecimalPlaces(projCurrency, snapshot.settings.decimalPlacesOverride))}
                  value={projEstRev}
                  onChange={(e) => setProjEstRev(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Estimated Cost ({projCurrency})
                </label>
                <input
                  type="number"
                  min="0"
                  step={String(10 ** -getEffectiveDecimalPlaces(projCurrency, snapshot.settings.decimalPlacesOverride))}
                  value={projEstCost}
                  onChange={(e) => setProjEstCost(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={projDesc}
                  onChange={(e) => setProjDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Internal Notes</label>
                <input
                  type="text"
                  value={projNotes}
                  onChange={(e) => setProjNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Saving...' : editingProject ? 'Save Changes' : 'Create Project'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Archive Confirmation Modal */}
      {archivingProject ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Archive Project {archivingProject.projectCode}?
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Archiving hides this project from active lists while preserving linked invoices, expenses, and audit records.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setArchivingProject(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleArchiveProject}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {busy ? 'Archiving...' : 'Archive Project'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Record Project Cost Modal */}
      {costModalOpen && selectedProject ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleRecordCost}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 my-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Record Project Cost · {selectedProject.projectCode}
              </h2>
              <button type="button" onClick={() => setCostModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Category *</label>
                <select
                  value={costCategory}
                  onChange={(e) => setCostCategory(e.target.value as ProjectCostCategory)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  {COST_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Cost Date *</label>
                <input
                  type="date"
                  required
                  value={costDate}
                  onChange={(e) => setCostDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Description *</label>
                <input
                  type="text"
                  required
                  value={costDesc}
                  onChange={(e) => setCostDesc(e.target.value)}
                  placeholder="On-site rigging and anchor bolting crew"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Vendor (optional)</label>
                <SearchableRecordPicker
                  value={costPartyId}
                  selectedLabel={costPartyId ? costPartyLabel || partyMap.get(costPartyId)?.displayName || 'Vendor' : ''}
                  placeholder="None / Direct cash cost"
                  searchPlaceholder="Search vendors..."
                  emptyText="No vendors match."
                  allowClear
                  clearLabel="None / Direct cash cost"
                  ariaLabel="Vendor"
                  onChange={(id, opt) => {
                    setCostPartyId(id);
                    setCostPartyLabel(opt?.label ?? '');
                    setCostBillId('');
                    setCostBillLabel('');
                  }}
                  onSearch={async (q, p) => {
                    const res = await repo.queryParties(snapshot.business.id, {
                      role: 'vendor',
                      status: 'all',
                      search: q || undefined,
                      page: p,
                      pageSize: 20,
                    });
                    return {
                      items: res.items.map((v) => ({
                        id: v.id,
                        label: v.displayName,
                        sublabel: v.email || v.phone || v.taxId || undefined,
                      })),
                      total: res.total,
                      page: res.page,
                      totalPages: res.totalPages,
                    };
                  }}
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Purchase Bill (optional)</label>
                <SearchableRecordPicker
                  value={costBillId}
                  selectedLabel={
                    costBillId
                      ? costBillLabel ||
                        (() => {
                          const b = billMap.get(costBillId);
                          return b ? `${b.documentNumber} · ${b.transactionCurrency} ${b.grandTotal}` : 'Purchase Bill';
                        })()
                      : ''
                  }
                  placeholder="None"
                  searchPlaceholder="Search issued purchase bills..."
                  emptyText="No issued purchase bills match."
                  allowClear
                  clearLabel="None"
                  ariaLabel="Purchase Bill"
                  onChange={(id, opt) => {
                    setCostBillId(id);
                    setCostBillLabel(opt?.label ?? '');
                  }}
                  onSearch={async (q, p) => {
                    const res = await repo.queryPurchaseBills(snapshot.business.id, {
                      status: 'issued',
                      partyId: costPartyId || undefined,
                      search: q || undefined,
                      page: p,
                      pageSize: 20,
                    });
                    return {
                      items: res.items.map((b) => ({
                        id: b.id,
                        label: `${b.documentNumber} · ${b.transactionCurrency} ${b.grandTotal}`,
                        sublabel: b.issueDate ? `Issued ${b.issueDate}` : undefined,
                      })),
                      total: res.total,
                      page: res.page,
                      totalPages: res.totalPages,
                    };
                  }}
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Currency</label>
                <select
                  value={costCurrency}
                  onChange={(e) => {
                    const next = e.target.value;
                    setCostCurrency(next);
                    if (next === baseCurrency) setCostRate('1');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Exchange Rate to {baseCurrency}
                </label>
                <input
                  type="number"
                  step="0.000001"
                  min="0.000001"
                  disabled={costCurrency === baseCurrency}
                  value={costCurrency === baseCurrency ? '1' : costRate}
                  onChange={(e) => setCostRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Amount ({costCurrency}) *</label>
                <input
                  type="number"
                  required
                  min="0.001"
                  step={String(10 ** -getEffectiveDecimalPlaces(costCurrency, snapshot.settings.decimalPlacesOverride))}
                  value={costAmount}
                  onChange={(e) => setCostAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 tabular-nums-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Reference No.</label>
                <input
                  type="text"
                  value={costRef}
                  onChange={(e) => setCostRef(e.target.value)}
                  placeholder="DC-4410"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCostModalOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Recording...' : 'Record Cost'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Void Cost Modal */}
      {voidingCost ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleVoidCost}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Void Project Cost</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Voiding &ldquo;{voidingCost.description}&rdquo; ({formatCurrency(voidingCost.baseAmount, baseCurrency, currencyOpts)}) excludes it from project actual costs while retaining the audit history.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Void Reason *</label>
              <input
                type="text"
                required
                value={voidCostReason}
                onChange={(e) => setVoidCostReason(e.target.value)}
                placeholder="Duplicate entry or vendor cancelled charge"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setVoidingCost(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Voiding...' : 'Confirm Void'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Attach Document Modal */}
      {docModalOpen && selectedProject ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddDocument}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Attach Project Document
              </h2>
              <button type="button" onClick={() => setDocModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Title *</label>
                <input
                  type="text"
                  required
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder="Signed BOQ Revision 2"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Document Type</label>
                <select
                  value={docType}
                  onChange={(e) => setDocType(e.target.value as ProjectDocumentType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  {DOCUMENT_TYPES.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Pick Local File (optional)</label>
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setDocFileName(f.name);
                      setDocMimeType(f.type || 'application/octet-stream');
                      setDocSizeBytes(f.size);
                      if (!docTitle.trim()) setDocTitle(f.name.replace(/\.[^.]+$/, ''));
                    }
                  }}
                  className="w-full text-xs text-slate-500"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">File Name</label>
                <input
                  type="text"
                  value={docFileName}
                  onChange={(e) => setDocFileName(e.target.value)}
                  placeholder="boq-signed-v2.pdf"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Notes</label>
                <input
                  type="text"
                  value={docNotes}
                  onChange={(e) => setDocNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDocModalOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Attaching...' : 'Attach Document'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {previewInvoice ? (
        <DocumentPrintPreviewModal
          documentType="invoice"
          document={previewInvoice}
          party={previewInvoice.partyId ? partyMap.get(previewInvoice.partyId) : undefined}
          repo={repo}
          snapshot={snapshot}
          onClose={() => setPreviewInvoice(null)}
          onPdfGenerated={onRefreshSnapshot}
        />
      ) : null}

      {unlinkingInvoice && selectedProject ? (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Unlink Invoice from {selectedProject.projectCode}?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This will remove the association between{' '}
              <strong>{unlinkingInvoice.documentNumber || 'Draft Invoice'}</strong> and{' '}
              <strong>{selectedProject.projectCode} · {selectedProject.name}</strong>.
              Any milestone allocations referencing this invoice on this project will also be unlinked.
              The invoice itself, its numbering, snapshots, taxes, and payment balances remain intact. This action is audited.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setUnlinkingInvoice(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmUnlinkInvoice}
                className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {busy ? 'Unlinking...' : 'Confirm Unlink'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
