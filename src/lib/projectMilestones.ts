import Decimal from 'decimal.js';
import { getEffectiveDecimalPlaces, roundCurrency, roundToStorageString } from './currency';
import type {
  AuditLogEntry,
  CustomerPayment,
  DerivedInvoiceBalanceDetails,
  Expense,
  Invoice,
  MilestoneAmountType,
  MilestoneDerivedStatus,
  PaymentRefund,
  Project,
  ProjectActivityEvent,
  ProjectCost,
  ProjectDocumentRecord,
  ProjectExpenseLink,
  ProjectInvoiceLink,
  ProjectMilestone,
  ProjectMilestoneInvoiceLink,
  ProjectMilestoneInvoiceSummaryItem,
  ProjectMilestoneSummary,
  RoundingMode,
} from '../types/openbiz';

export const MILESTONE_STATUS_LABELS: Record<MilestoneDerivedStatus, string> = {
  planned: 'Planned',
  partially_invoiced: 'Partially Invoiced',
  invoiced: 'Invoiced',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  overdue: 'Overdue',
};

export function computeMilestonePlannedAmount(params: {
  amountType: MilestoneAmountType;
  percentageValue?: string | number | null;
  fixedAmount?: string | number | null;
  contractValue: string | number;
  currency: string;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
}): string {
  const decimals = getEffectiveDecimalPlaces(params.currency, params.decimalPlacesOverride);
  if (params.amountType === 'percent') {
    const pct = new Decimal(params.percentageValue || 0);
    if (pct.lte(0) || pct.gt(100)) {
      throw new Error('Percentage milestone must be greater than 0 and at most 100.');
    }
    const contract = new Decimal(params.contractValue || 0);
    if (contract.lte(0)) {
      throw new Error('Set a positive contract value on the project before creating percentage milestones.');
    }
    return roundToStorageString(contract.times(pct).div(100), decimals, params.roundingMode);
  }

  const fixed = new Decimal(params.fixedAmount || 0);
  if (fixed.lte(0)) {
    throw new Error('Fixed milestone amount must be greater than zero.');
  }
  return roundToStorageString(fixed, decimals, params.roundingMode);
}

function convertInvoiceAmountToProjectCurrency(
  amountTx: Decimal,
  invoice: Invoice,
  project: Project,
  projectDecimals: number,
  roundingMode: RoundingMode,
): Decimal {
  if (invoice.transactionCurrency === project.currency) {
    return roundCurrency(amountTx, projectDecimals, roundingMode);
  }
  const invRate = new Decimal(invoice.exchangeRate || 1);
  const projRate = new Decimal(project.exchangeRate || 1);
  if (projRate.lte(0)) return roundCurrency(amountTx, projectDecimals, roundingMode);
  return roundCurrency(amountTx.times(invRate).div(projRate), projectDecimals, roundingMode);
}

export function deriveMilestoneSummaries(params: {
  project: Project;
  milestones: ProjectMilestone[];
  links: ProjectMilestoneInvoiceLink[];
  invoices: Invoice[];
  invoiceBalances: Record<string, DerivedInvoiceBalanceDetails>;
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
  today?: string;
}): ProjectMilestoneSummary[] {
  const { project, roundingMode } = params;
  const projectDecimals = getEffectiveDecimalPlaces(project.currency, params.decimalPlacesOverride);
  const today = params.today || new Date().toISOString().slice(0, 10);
  const invMap = new Map(params.invoices.map((i) => [i.id, i]));
  const contractVal = new Decimal(project.contractValue || 0);

  const sortedMilestones = [...params.milestones]
    .filter((m) => m.projectId === project.id)
    .sort((a, b) => a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt));

  return sortedMilestones.map((m) => {
    // Recompute planned amount live for percentage milestones if contract value exists,
    // falling back to stored plannedAmount to protect historical consistency.
    const plannedDec =
      m.amountType === 'percent' && m.percentageValue && contractVal.gt(0)
        ? roundCurrency(contractVal.times(new Decimal(m.percentageValue)).div(100), projectDecimals, roundingMode)
        : roundCurrency(new Decimal(m.plannedAmount || 0), projectDecimals, roundingMode);

    let invoiced = new Decimal(0);
    let draftLinked = new Decimal(0);
    let cashCollected = new Decimal(0);
    let creditApplied = new Decimal(0);
    let outstanding = new Decimal(0);
    let overdue = new Decimal(0);
    let isLockedByIssuedInvoice = false;

    const linkedInvoices: ProjectMilestoneInvoiceSummaryItem[] = [];
    const msLinks = params.links.filter((l) => l.projectId === project.id && l.milestoneId === m.id);

    for (const link of msLinks) {
      const inv = invMap.get(link.invoiceId);
      if (!inv) continue;

      const allocTx = new Decimal(link.allocatedAmount || 0);
      const isDraft = inv.status === 'draft';
      const isCancelled = inv.status === 'cancelled';
      const allocProj = convertInvoiceAmountToProjectCurrency(allocTx, inv, project, projectDecimals, roundingMode);

      if (isCancelled) {
        linkedInvoices.push({
          link,
          invoice: inv,
          allocatedInProjectCurrency: allocProj.toFixed(projectDecimals),
          collectedInProjectCurrency: (0).toFixed(projectDecimals),
          creditAppliedInProjectCurrency: (0).toFixed(projectDecimals),
          outstandingInProjectCurrency: (0).toFixed(projectDecimals),
          isOverdue: false,
          isDraft: false,
          isCancelled: true,
        });
        continue;
      }

      if (isDraft) {
        draftLinked = draftLinked.plus(allocProj);
        linkedInvoices.push({
          link,
          invoice: inv,
          allocatedInProjectCurrency: allocProj.toFixed(projectDecimals),
          collectedInProjectCurrency: (0).toFixed(projectDecimals),
          creditAppliedInProjectCurrency: (0).toFixed(projectDecimals),
          outstandingInProjectCurrency: (0).toFixed(projectDecimals),
          isOverdue: false,
          isDraft: true,
          isCancelled: false,
        });
        continue;
      }

      // Issued invoice
      isLockedByIssuedInvoice = true;
      const grandTotalTx = new Decimal(inv.grandTotal || 0);
      const share = grandTotalTx.gt(0) ? Decimal.min(1, allocTx.div(grandTotalTx)) : new Decimal(0);
      const bal = params.invoiceBalances[inv.id];
      const netPaidTx = new Decimal(bal?.netAmountPaid ?? 0);
      const creditTx = new Decimal(bal?.creditApplied ?? 0);
      const dueTx = new Decimal(bal?.balanceDue ?? inv.grandTotal ?? 0);

      const collectedProj = convertInvoiceAmountToProjectCurrency(
        netPaidTx.times(share),
        inv,
        project,
        projectDecimals,
        roundingMode,
      );
      const creditProj = convertInvoiceAmountToProjectCurrency(
        creditTx.times(share),
        inv,
        project,
        projectDecimals,
        roundingMode,
      );
      const dueProj = convertInvoiceAmountToProjectCurrency(
        dueTx.times(share),
        inv,
        project,
        projectDecimals,
        roundingMode,
      );
      const isInvOverdue = Boolean(inv.dueDate && inv.dueDate < today && dueProj.gt(0));

      invoiced = invoiced.plus(allocProj);
      cashCollected = cashCollected.plus(collectedProj);
      creditApplied = creditApplied.plus(creditProj);
      outstanding = outstanding.plus(dueProj);
      if (isInvOverdue) {
        overdue = overdue.plus(dueProj);
      }

      linkedInvoices.push({
        link,
        invoice: inv,
        allocatedInProjectCurrency: allocProj.toFixed(projectDecimals),
        collectedInProjectCurrency: collectedProj.toFixed(projectDecimals),
        creditAppliedInProjectCurrency: creditProj.toFixed(projectDecimals),
        outstandingInProjectCurrency: dueProj.toFixed(projectDecimals),
        isOverdue: isInvOverdue,
        isDraft: false,
        isCancelled: false,
      });
    }

    const unbilled = Decimal.max(0, plannedDec.minus(invoiced));
    const settled = cashCollected.plus(creditApplied);
    const isPaymentDatePastDue = Boolean(m.expectedPaymentDate && m.expectedPaymentDate < today);
    const isInvoiceDatePastDue = Boolean(m.expectedInvoiceDate && m.expectedInvoiceDate < today);
    const isBillingDateOverdue = unbilled.gt(0) && (isInvoiceDatePastDue || isPaymentDatePastDue);

    let derivedStatus: MilestoneDerivedStatus;
    if (invoiced.gt(0) && outstanding.lte(0) && (plannedDec.lte(0) || invoiced.gte(plannedDec))) {
      derivedStatus = 'paid';
    } else if (overdue.gt(0) || (unbilled.gt(0) && isPaymentDatePastDue)) {
      derivedStatus = 'overdue';
    } else if (settled.gt(0) && outstanding.gt(0)) {
      derivedStatus = 'partially_paid';
    } else if (invoiced.gt(0) && (plannedDec.lte(0) || invoiced.gte(plannedDec))) {
      derivedStatus = 'invoiced';
    } else if (invoiced.gt(0) && plannedDec.gt(0) && invoiced.lt(plannedDec)) {
      derivedStatus = 'partially_invoiced';
    } else {
      derivedStatus = 'planned';
    }

    return {
      milestone: m,
      plannedAmount: roundToStorageString(plannedDec, projectDecimals, roundingMode),
      invoicedAmount: roundToStorageString(invoiced, projectDecimals, roundingMode),
      draftLinkedAmount: roundToStorageString(draftLinked, projectDecimals, roundingMode),
      cashCollectedAmount: roundToStorageString(cashCollected, projectDecimals, roundingMode),
      creditAppliedAmount: roundToStorageString(creditApplied, projectDecimals, roundingMode),
      outstandingAmount: roundToStorageString(outstanding, projectDecimals, roundingMode),
      unbilledAmount: roundToStorageString(unbilled, projectDecimals, roundingMode),
      overdueAmount: roundToStorageString(overdue, projectDecimals, roundingMode),
      isLockedByIssuedInvoice,
      isBillingDateOverdue,
      derivedStatus,
      linkedInvoices,
    };
  });
}

export interface MilestoneScheduleRollup {
  currency: string;
  plannedTotal: string;
  invoicedTotal: string;
  draftLinkedTotal: string;
  cashCollectedTotal: string;
  creditAppliedTotal: string;
  outstandingTotal: string;
  unbilledTotal: string;
  overdueTotal: string;
  scheduledPercentOfContract: string;
  invoicedPercentOfContract: string;
  collectedPercentOfContract: string;
  totalMilestones: number;
  paidCount: number;
  overdueCount: number;
}

export function deriveMilestoneScheduleRollup(params: {
  project: Project;
  summaries: ProjectMilestoneSummary[];
  roundingMode: RoundingMode;
  decimalPlacesOverride?: number | null;
}): MilestoneScheduleRollup {
  const { project, summaries, roundingMode } = params;
  const decimals = getEffectiveDecimalPlaces(project.currency, params.decimalPlacesOverride);
  const contractVal = new Decimal(project.contractValue || 0);

  let planned = new Decimal(0);
  let invoiced = new Decimal(0);
  let draftLinked = new Decimal(0);
  let collected = new Decimal(0);
  let creditApplied = new Decimal(0);
  let outstanding = new Decimal(0);
  let unbilled = new Decimal(0);
  let overdue = new Decimal(0);
  let paidCount = 0;
  let overdueCount = 0;

  for (const s of summaries) {
    planned = planned.plus(s.plannedAmount);
    invoiced = invoiced.plus(s.invoicedAmount);
    draftLinked = draftLinked.plus(s.draftLinkedAmount);
    collected = collected.plus(s.cashCollectedAmount);
    creditApplied = creditApplied.plus(s.creditAppliedAmount);
    outstanding = outstanding.plus(s.outstandingAmount);
    unbilled = unbilled.plus(s.unbilledAmount);
    overdue = overdue.plus(s.overdueAmount);
    if (s.derivedStatus === 'paid') paidCount += 1;
    if (s.derivedStatus === 'overdue') overdueCount += 1;
  }

  const pctOf = (num: Decimal, den: Decimal) =>
    den.gt(0) ? roundCurrency(num.div(den).times(100), 1, roundingMode).toFixed(1) : '0.0';

  const baseForPct = contractVal.gt(0) ? contractVal : planned;

  return {
    currency: project.currency,
    plannedTotal: roundToStorageString(planned, decimals, roundingMode),
    invoicedTotal: roundToStorageString(invoiced, decimals, roundingMode),
    draftLinkedTotal: roundToStorageString(draftLinked, decimals, roundingMode),
    cashCollectedTotal: roundToStorageString(collected, decimals, roundingMode),
    creditAppliedTotal: roundToStorageString(creditApplied, decimals, roundingMode),
    outstandingTotal: roundToStorageString(outstanding, decimals, roundingMode),
    unbilledTotal: roundToStorageString(unbilled, decimals, roundingMode),
    overdueTotal: roundToStorageString(overdue, decimals, roundingMode),
    scheduledPercentOfContract: pctOf(planned, contractVal),
    invoicedPercentOfContract: pctOf(invoiced, baseForPct),
    collectedPercentOfContract: pctOf(collected, baseForPct),
    totalMilestones: summaries.length,
    paidCount,
    overdueCount,
  };
}

export function deriveProjectActivityTimeline(params: {
  project: Project;
  milestones: ProjectMilestone[];
  invoiceLinks: ProjectInvoiceLink[];
  invoices: Invoice[];
  payments: CustomerPayment[];
  paymentRefunds: PaymentRefund[];
  projectCosts: ProjectCost[];
  expenseLinks: ProjectExpenseLink[];
  expenses: Expense[];
  documents: ProjectDocumentRecord[];
  auditLogs?: AuditLogEntry[];
}): ProjectActivityEvent[] {
  const { project } = params;
  const events: ProjectActivityEvent[] = [];
  const invMap = new Map(params.invoices.map((i) => [i.id, i]));
  const expMap = new Map(params.expenses.map((e) => [e.id, e]));
  const linkedInvIds = new Set(
    params.invoiceLinks.filter((l) => l.projectId === project.id).map((l) => l.invoiceId),
  );
  const milestoneIds = new Set(params.milestones.filter((m) => m.projectId === project.id).map((m) => m.id));

  events.push({
    id: `proj-created-${project.id}`,
    kind: 'project',
    timestamp: project.createdAt,
    date: project.startDate || project.createdAt.slice(0, 10),
    title: `Project created (${project.projectCode})`,
    detail: project.name,
    amount: new Decimal(project.contractValue || 0).gt(0) ? project.contractValue : null,
    currency: new Decimal(project.contractValue || 0).gt(0) ? project.currency : null,
    reference: project.projectCode,
  });

  if (project.actualEndDate && project.status === 'completed') {
    events.push({
      id: `proj-completed-${project.id}`,
      kind: 'project',
      timestamp: project.updatedAt || `${project.actualEndDate}T23:59:59.000Z`,
      date: project.actualEndDate,
      title: `Project marked completed`,
      detail: `Actual completion date recorded on ${project.actualEndDate}.`,
      reference: project.projectCode,
    });
  }

  for (const ms of params.milestones) {
    if (ms.projectId !== project.id) continue;
    events.push({
      id: `ms-created-${ms.id}`,
      kind: 'milestone',
      timestamp: ms.createdAt,
      date: ms.expectedInvoiceDate || ms.createdAt.slice(0, 10),
      title: `Milestone added: ${ms.name}`,
      detail:
        ms.amountType === 'percent' && ms.percentageValue
          ? `${Number(ms.percentageValue)}% of contract value`
          : 'Fixed billing milestone',
      amount: ms.plannedAmount,
      currency: project.currency,
    });
  }

  for (const link of params.invoiceLinks) {
    if (link.projectId !== project.id) continue;
    const inv = invMap.get(link.invoiceId);
    if (!inv) continue;
    events.push({
      id: `inv-${inv.id}`,
      kind: 'invoice',
      timestamp: inv.lockedAt || inv.createdAt || link.createdAt,
      date: inv.issueDate,
      title:
        inv.status === 'issued'
          ? `Invoice issued: ${inv.documentNumber || 'Invoice'}`
          : inv.status === 'cancelled'
            ? `Invoice cancelled: ${inv.documentNumber || 'Invoice'}`
            : `Draft invoice linked to project`,
      detail: inv.dueDate ? `Due ${inv.dueDate}` : `Status: ${inv.status}`,
      amount: inv.grandTotal,
      currency: inv.transactionCurrency,
      reference: inv.documentNumber,
    });
  }

  const paymentById = new Map(params.payments.map((p) => [p.id, p]));
  for (const pay of params.payments) {
    if (pay.status === 'reversed') continue;
    const matchedAllocs = pay.allocations.filter((a) => linkedInvIds.has(a.invoiceId));
    if (matchedAllocs.length === 0) continue;
    const allocTotal = matchedAllocs.reduce((sum, a) => sum.plus(a.allocatedAmount || 0), new Decimal(0));
    const invLabels = matchedAllocs
      .map((a) => invMap.get(a.invoiceId)?.documentNumber || 'Invoice')
      .join(', ');
    events.push({
      id: `pay-${pay.id}`,
      kind: 'payment',
      timestamp: pay.createdAt,
      date: pay.paymentDate,
      title: `Payment received: ${pay.documentNumber}`,
      detail: `Allocated to ${invLabels} via ${pay.paymentMethod.replace('_', ' ')}`,
      amount: allocTotal.toFixed(2),
      currency: pay.transactionCurrency,
      reference: pay.documentNumber,
    });
  }

  for (const ref of params.paymentRefunds) {
    if (ref.status === 'voided') continue;
    const matched = ref.allocations.filter((ra) => linkedInvIds.has(ra.invoiceId));
    if (matched.length === 0) continue;
    const total = matched.reduce((sum, a) => sum.plus(a.refundedAmount || 0), new Decimal(0));
    const parentPay = paymentById.get(ref.originalPaymentId);
    events.push({
      id: `refund-${ref.id}`,
      kind: 'payment',
      timestamp: ref.createdAt,
      date: ref.refundDate,
      title: `Payment refunded: ${ref.refundNumber}`,
      detail: ref.reason,
      amount: `-${total.toFixed(2)}`,
      currency: parentPay?.transactionCurrency ?? null,
      reference: ref.refundNumber,
    });
  }

  for (const cost of params.projectCosts) {
    if (cost.projectId !== project.id) continue;
    events.push({
      id: `cost-${cost.id}`,
      kind: 'cost',
      timestamp: cost.createdAt,
      date: cost.costDate,
      title:
        cost.status === 'voided'
          ? `Project cost voided (${cost.costCategory})`
          : `Project cost recorded (${cost.costCategory})`,
      detail: cost.status === 'voided' && cost.voidReason ? `${cost.description} — Voided: ${cost.voidReason}` : cost.description,
      amount: cost.amount,
      currency: cost.transactionCurrency,
      reference: cost.referenceNo,
    });
  }

  for (const el of params.expenseLinks) {
    if (el.projectId !== project.id) continue;
    const exp = expMap.get(el.expenseId);
    if (!exp) continue;
    events.push({
      id: `exp-${exp.id}`,
      kind: 'expense',
      timestamp: el.createdAt || exp.createdAt,
      date: exp.expenseDate,
      title: `Expense linked: ${exp.documentNumber}`,
      detail: exp.description,
      amount: exp.totalAmount,
      currency: exp.transactionCurrency,
      reference: exp.documentNumber,
    });
  }

  for (const doc of params.documents) {
    if (doc.projectId !== project.id) continue;
    events.push({
      id: `doc-${doc.id}`,
      kind: 'document',
      timestamp: doc.createdAt,
      date: doc.createdAt.slice(0, 10),
      title: `Document attached: ${doc.title}`,
      detail: `${doc.documentType.replace('_', ' ')} · ${doc.fileName}`,
    });
  }

  for (const log of params.auditLogs ?? []) {
    if (log.businessId !== project.businessId) continue;
    const isRelevant =
      log.entityId === project.id ||
      (log.entityType === 'project_milestones' && log.entityId !== null && milestoneIds.has(log.entityId));
    if (!isRelevant) continue;
    if (log.action === 'create_project' || log.action === 'create_project_milestone') continue;
    events.push({
      id: `audit-${log.id}`,
      kind: 'audit',
      timestamp: log.createdAt,
      date: log.createdAt.slice(0, 10),
      title: log.action.replace(/_/g, ' '),
      detail: log.summary,
    });
  }

  return events.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.date.localeCompare(a.date));
}
