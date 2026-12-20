import type { Stage4BusinessReport } from './salesMath';
import type { Project, ProjectProfitabilitySummary, Stage5ReportFilters } from '../types/openbiz';

export type ReportTab =
  | 'sales'
  | 'top_products'
  | 'salespeople'
  | 'transactions'
  | 'expenses'
  | 'receivables'
  | 'payables'
  | 'projects';

export interface PreparedReportExport {
  csvFileName: string;
  jsonFileName: string;
  headers: string[];
  csvRows: Array<Array<string | number | boolean | null | undefined>>;
  jsonPayload: {
    businessName: string;
    baseCurrency: string;
    reportTab: ReportTab;
    exportedAt: string;
    filters: Stage5ReportFilters;
    summary: Record<string, string | number | null>;
    rows: unknown[];
  };
}

export function buildReportTabExport(params: {
  activeTab: ReportTab;
  businessName: string;
  baseCurrency: string;
  filters: Stage5ReportFilters;
  report: Stage4BusinessReport;
  projectSummaries: Array<{ project: Project; customerName: string | null; summary: ProjectProfitabilitySummary }>;
}): PreparedReportExport {
  const { activeTab, businessName, baseCurrency, filters, report, projectSummaries } = params;
  const prefix = businessName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'openbiz';
  const exportedAt = new Date().toISOString();

  if (activeTab === 'sales') {
    return {
      csvFileName: `${prefix}-sales-summary.csv`,
      jsonFileName: `${prefix}-sales-summary.json`,
      headers: [
        'Period',
        'Issued Invoices',
        `Ex-Tax Revenue (${baseCurrency})`,
        `Tax (${baseCurrency})`,
        `Gross Invoiced (${baseCurrency})`,
        `Cash Collected (${baseCurrency})`,
        `Balance Due (${baseCurrency})`,
      ],
      csvRows: report.sales.monthlyRows.map((row) => [
        row.period,
        row.invoiceCount,
        row.exTaxBase,
        row.taxBase,
        row.grossBase,
        row.collectedBase,
        row.dueBase,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          issuedCount: report.sales.issuedCount,
          revenueExTaxBase: report.sales.revenueExTaxBase,
          taxTotalBase: report.sales.taxTotalBase,
          grossInvoicedBase: report.sales.grossInvoicedBase,
          collectedBase: report.sales.collectedBase,
          outstandingBase: report.sales.outstandingBase,
        },
        rows: report.sales.monthlyRows,
      },
    };
  }

  if (activeTab === 'top_products') {
    return {
      csvFileName: `${prefix}-top-products-services.csv`,
      jsonFileName: `${prefix}-top-products-services.json`,
      headers: [
        'Type',
        'SKU',
        'Product / Service',
        'Invoices',
        'Quantity Sold',
        `Ex-Tax Revenue (${baseCurrency})`,
        `Tax (${baseCurrency})`,
        `Gross Revenue (${baseCurrency})`,
      ],
      csvRows: report.topProducts.rows.map((row) => [
        row.itemType,
        row.sku,
        row.productName,
        row.invoiceCount,
        row.quantitySold,
        row.exTaxBase,
        row.taxBase,
        row.grossBase,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          distinctCount: report.topProducts.distinctCount,
          totalUnitsSold: report.topProducts.totalUnitsSold,
          totalExTaxBase: report.topProducts.totalExTaxBase,
          topProductName: report.topProducts.topProductName,
        },
        rows: report.topProducts.rows,
      },
    };
  }

  if (activeTab === 'salespeople') {
    const selectedId = report.salespeople.selectedSalespersonId;
    if (selectedId) {
      const individual = report.salespeople.rows.find((r) => r.salespersonId === selectedId) ?? report.salespeople.rows[0] ?? null;
      const slug = (individual?.name ?? selectedId)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'salesperson';
      return {
        csvFileName: `${prefix}-salesperson-${slug}-products.csv`,
        jsonFileName: `${prefix}-salesperson-${slug}-products.json`,
        headers: [
          'Salesperson',
          'Product / Service',
          'SKU',
          'Type',
          'Invoices',
          'Quantity Sold',
          `Ex-Tax Revenue (${baseCurrency})`,
          `Tax (${baseCurrency})`,
          `Gross Revenue (${baseCurrency})`,
        ],
        csvRows: report.salespeople.productRows.map((p) => [
          individual?.name ?? '',
          p.productName,
          p.sku,
          p.itemType,
          p.invoiceCount,
          p.quantitySold,
          p.exTaxBase,
          p.taxBase,
          p.grossBase,
        ]),
        jsonPayload: {
          businessName,
          baseCurrency,
          reportTab: activeTab,
          exportedAt,
          filters,
          summary: {
            salespersonId: selectedId,
            salespersonName: individual?.name ?? null,
            commissionRate: individual?.commissionRate ?? '0.00',
            issuedInvoicesCount: individual?.invoiceCount ?? 0,
            revenueExTaxBase: individual?.revenueExTaxBase ?? '0.00',
            taxTotalBase: individual?.taxTotalBase ?? '0.00',
            grossInvoicedBase: individual?.grossInvoicedBase ?? '0.00',
            collectedBase: individual?.collectedBase ?? '0.00',
            outstandingBase: individual?.outstandingBase ?? '0.00',
            estimatedCommissionBase: individual?.estimatedCommissionBase ?? '0.00',
            distinctProductsCount: individual?.distinctProductsCount ?? 0,
            totalUnitsSold: individual?.totalUnitsSold ?? '0',
            quotationCount: individual?.quotationCount ?? 0,
            quotedValueBase: individual?.quotedValueBase ?? '0.00',
          },
          rows: report.salespeople.productRows,
        },
      };
    }

    return {
      csvFileName: `${prefix}-salespeople-performance.csv`,
      jsonFileName: `${prefix}-salespeople-performance.json`,
      headers: [
        'Salesperson',
        'Email',
        'Status',
        'Commission %',
        'Issued Invoices',
        'Distinct Products',
        'Units Sold',
        `Ex-Tax Revenue (${baseCurrency})`,
        `Tax (${baseCurrency})`,
        `Gross Invoiced (${baseCurrency})`,
        `Cash Collected (${baseCurrency})`,
        `Outstanding (${baseCurrency})`,
        `Estimated Commission (${baseCurrency})`,
        'Quotations (Non-Sale)',
        `Quoted Value (${baseCurrency})`,
      ],
      csvRows: report.salespeople.rows.map((row) => [
        row.name,
        row.email ?? '',
        row.isActive ? 'Active' : 'Inactive',
        row.commissionRate,
        row.invoiceCount,
        row.distinctProductsCount,
        row.totalUnitsSold,
        row.revenueExTaxBase,
        row.taxTotalBase,
        row.grossInvoicedBase,
        row.collectedBase,
        row.outstandingBase,
        row.estimatedCommissionBase,
        row.quotationCount,
        row.quotedValueBase,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          activeCount: report.salespeople.activeCount,
          attributedInvoicesCount: report.salespeople.attributedInvoicesCount,
          revenueExTaxBase: report.salespeople.revenueExTaxBase,
          taxTotalBase: report.salespeople.taxTotalBase,
          grossInvoicedBase: report.salespeople.grossInvoicedBase,
          collectedBase: report.salespeople.collectedBase,
          outstandingBase: report.salespeople.outstandingBase,
          totalCommissionBase: report.salespeople.totalCommissionBase,
          unassignedInvoicesCount: report.salespeople.unassignedInvoicesCount,
          unassignedRevenueExTaxBase: report.salespeople.unassignedRevenueExTaxBase,
          unassignedCollectedBase: report.salespeople.unassignedCollectedBase,
        },
        rows: report.salespeople.rows,
      },
    };
  }

  if (activeTab === 'transactions') {
    return {
      csvFileName: `${prefix}-all-transactions.csv`,
      jsonFileName: `${prefix}-all-transactions.json`,
      headers: [
        'Date',
        'Type',
        'Document #',
        'Party / Counterparty',
        'Project',
        'Description',
        'Reference #',
        'Currency',
        'Tx Amount',
        `Base Amount (${baseCurrency})`,
        `Balance Due (${baseCurrency})`,
        'Status',
      ],
      csvRows: report.transactions.rows.map((row) => [
        row.date,
        row.typeLabel,
        row.documentNumber,
        row.partyName,
        row.projectCode ?? '',
        row.description,
        row.referenceNo ?? '',
        row.transactionCurrency,
        row.transactionAmount,
        row.baseAmount,
        row.balanceDueBase ?? '',
        row.status,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          totalCount: report.transactions.totalCount,
          inflowBase: report.transactions.inflowBase,
          outflowBase: report.transactions.outflowBase,
        },
        rows: report.transactions.rows,
      },
    };
  }

  if (activeTab === 'expenses') {
    return {
      csvFileName: `${prefix}-expenses-by-category.csv`,
      jsonFileName: `${prefix}-expenses-by-category.json`,
      headers: [
        'Category',
        'Entries',
        `Subtotal Ex-Tax (${baseCurrency})`,
        `Tax (${baseCurrency})`,
        `Total (${baseCurrency})`,
        'Share %',
      ],
      csvRows: report.expenses.categoryRows.map((row) => [
        row.categoryName,
        row.entryCount,
        row.subtotalBase,
        row.taxBase,
        row.totalBase,
        row.sharePercent,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          recordedCount: report.expenses.recordedCount,
          generalCount: report.expenses.generalCount,
          generalTotalBase: report.expenses.generalTotalBase,
          dailyRegisterCount: report.expenses.dailyRegisterCount,
          dailyRegisterTotalBase: report.expenses.dailyRegisterTotalBase,
          totalExpensesBase: report.expenses.totalExpensesBase,
          totalPurchasesBilledBase: report.expenses.totalPurchasesBilledBase,
        },
        rows: report.expenses.categoryRows,
      },
    };
  }

  if (activeTab === 'receivables') {
    return {
      csvFileName: `${prefix}-customer-receivables.csv`,
      jsonFileName: `${prefix}-customer-receivables.json`,
      headers: [
        'Customer / Recipient',
        'One-Time Recipient',
        'Open Invoices',
        'Overdue Invoices',
        `Total Billed (${baseCurrency})`,
        `Total Paid (${baseCurrency})`,
        `Balance Due (${baseCurrency})`,
        `Overdue Balance (${baseCurrency})`,
      ],
      csvRows: report.receivables.rows.map((row) => [
        row.customerName,
        row.isOneTime ? 'Yes' : 'No',
        row.openInvoiceCount,
        row.overdueInvoiceCount,
        row.totalBilledBase,
        row.totalPaidBase,
        row.balanceDueBase,
        row.overdueBalanceBase,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          totalReceivableBase: report.receivables.totalReceivableBase,
          totalOverdueBase: report.receivables.totalOverdueBase,
          accountCount: report.receivables.rows.length,
        },
        rows: report.receivables.rows,
      },
    };
  }

  if (activeTab === 'payables') {
    return {
      csvFileName: `${prefix}-vendor-payables.csv`,
      jsonFileName: `${prefix}-vendor-payables.json`,
      headers: [
        'Vendor',
        'Open Bills',
        'Overdue Bills',
        `Total Billed (${baseCurrency})`,
        `Total Paid (${baseCurrency})`,
        `Balance Due (${baseCurrency})`,
        `Overdue Balance (${baseCurrency})`,
      ],
      csvRows: report.payables.rows.map((row) => [
        row.vendorName,
        row.openBillCount,
        row.overdueBillCount,
        row.totalBilledBase,
        row.totalPaidBase,
        row.balanceDueBase,
        row.overdueBalanceBase,
      ]),
      jsonPayload: {
        businessName,
        baseCurrency,
        reportTab: activeTab,
        exportedAt,
        filters,
        summary: {
          totalPayableBase: report.payables.totalPayableBase,
          totalOverdueBase: report.payables.totalOverdueBase,
          vendorCount: report.payables.rows.length,
        },
        rows: report.payables.rows,
      },
    };
  }

  return {
    csvFileName: `${prefix}-project-profitability.csv`,
    jsonFileName: `${prefix}-project-profitability.json`,
    headers: [
      'Project Code',
      'Project Name',
      'Customer',
      'Status',
      `Estimated Cost (${baseCurrency})`,
      `Actual Cost (${baseCurrency})`,
      `Cost Variance (${baseCurrency})`,
      `Revenue Ex-Tax (${baseCurrency})`,
      `Cash Collected (${baseCurrency})`,
      `Net Profit (${baseCurrency})`,
      'Margin %',
    ],
    csvRows: projectSummaries.map((entry) => [
      entry.project.projectCode,
      entry.project.name,
      entry.customerName ?? '',
      entry.project.status,
      entry.summary.estimatedCostBase,
      entry.summary.actualCost,
      entry.summary.costVariance,
      entry.summary.revenueExTax,
      entry.summary.cashCollected,
      entry.summary.profit,
      entry.summary.profitMarginPercent,
    ]),
    jsonPayload: {
      businessName,
      baseCurrency,
      reportTab: activeTab,
      exportedAt,
      filters,
      summary: {
        projectCount: projectSummaries.length,
      },
      rows: projectSummaries.map((entry) => ({
        projectCode: entry.project.projectCode,
        name: entry.project.name,
        customerName: entry.customerName,
        status: entry.project.status,
        ...entry.summary,
      })),
    },
  };
}
