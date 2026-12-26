import type { PermissionKey, RoleKey, RolePermissionRule } from '../types/openbiz';

export const ALL_ROLE_KEYS: RoleKey[] = ['owner', 'admin', 'manager', 'salesperson', 'accountant', 'viewer'];

export const ALL_PERMISSION_KEYS: PermissionKey[] = [
  'documents.read',
  'sales.write',
  'payments.write',
  'purchases.write',
  'expenses.write',
  'projects.write',
  'inventory.write',
  'cash_bank.write',
  'reports.export',
  'audit.read',
  'settings.manage',
  'rbac.manage',
];

export const ROLE_LABELS: Record<RoleKey, string> = {
  owner: 'Owner',
  admin: 'Admin',
  manager: 'Manager',
  salesperson: 'Salesperson',
  accountant: 'Accountant',
  viewer: 'Viewer (Read-Only)',
};

export const PERMISSION_LABELS: Record<PermissionKey, { label: string; description: string }> = {
  'documents.read': {
    label: 'Read Workspace Data',
    description: 'View customers, vendors, products, quotations, invoices, and operational ledgers.',
  },
  'sales.write': {
    label: 'Sales & CRM Writes',
    description: 'Create or edit customers, products, quotations, invoices, and document PDFs.',
  },
  'payments.write': {
    label: 'Customer Payments & Credit Notes',
    description: 'Record customer payments, allocations, payment refunds, and credit notes.',
  },
  'purchases.write': {
    label: 'Purchases & Vendor Payables',
    description: 'Create purchase bills, vendor payments, and vendor refunds.',
  },
  'expenses.write': {
    label: 'General Expenses',
    description: 'Record and void operating expense entries and upload receipts.',
  },
  'projects.write': {
    label: 'Projects & Job Costing',
    description: 'Manage projects, link invoices/expenses, and record project costs.',
  },
  'inventory.write': {
    label: 'Warehouse & Inventory',
    description: 'Manage warehouses, stock movements, transfers, dispatches, and returns.',
  },
  'cash_bank.write': {
    label: 'Cash & Bank Ledger',
    description: 'Manage cash/bank accounts, transfers, linked postings, and reconciliation.',
  },
  'reports.export': {
    label: 'Reports & CSV/JSON Exports',
    description: 'Export sales, receivables, payables, and project profitability reports.',
  },
  'audit.read': {
    label: 'Audit Log Access',
    description: 'Inspect immutable business activity logs and export audit history.',
  },
  'settings.manage': {
    label: 'Business Settings & Modules',
    description: 'Configure business profile, currencies, taxes, templates, branding, and modules.',
  },
  'rbac.manage': {
    label: 'Team & RBAC Management',
    description: 'Invite team members, change role assignments, and edit permission rules.',
  },
};

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, Record<PermissionKey, boolean>> = {
  owner: {
    'documents.read': true,
    'sales.write': true,
    'payments.write': true,
    'purchases.write': true,
    'expenses.write': true,
    'projects.write': true,
    'inventory.write': true,
    'cash_bank.write': true,
    'reports.export': true,
    'audit.read': true,
    'settings.manage': true,
    'rbac.manage': true,
  },
  admin: {
    'documents.read': true,
    'sales.write': true,
    'payments.write': true,
    'purchases.write': true,
    'expenses.write': true,
    'projects.write': true,
    'inventory.write': true,
    'cash_bank.write': true,
    'reports.export': true,
    'audit.read': true,
    'settings.manage': true,
    'rbac.manage': true,
  },
  manager: {
    'documents.read': true,
    'sales.write': true,
    'payments.write': true,
    'purchases.write': true,
    'expenses.write': true,
    'projects.write': true,
    'inventory.write': true,
    'cash_bank.write': true,
    'reports.export': true,
    'audit.read': false,
    'settings.manage': false,
    'rbac.manage': false,
  },
  salesperson: {
    'documents.read': true,
    'sales.write': true,
    'payments.write': false,
    'purchases.write': false,
    'expenses.write': false,
    'projects.write': false,
    'inventory.write': false,
    'cash_bank.write': false,
    'reports.export': false,
    'audit.read': false,
    'settings.manage': false,
    'rbac.manage': false,
  },
  accountant: {
    'documents.read': true,
    'sales.write': false,
    'payments.write': true,
    'purchases.write': true,
    'expenses.write': true,
    'projects.write': false,
    'inventory.write': true,
    'cash_bank.write': true,
    'reports.export': true,
    'audit.read': true,
    'settings.manage': false,
    'rbac.manage': false,
  },
  viewer: {
    'documents.read': true,
    'sales.write': false,
    'payments.write': false,
    'purchases.write': false,
    'expenses.write': false,
    'projects.write': false,
    'inventory.write': false,
    'cash_bank.write': false,
    'reports.export': false,
    'audit.read': false,
    'settings.manage': false,
    'rbac.manage': false,
  },
};

export function buildDefaultRolePermissions(businessId: string): RolePermissionRule[] {
  const out: RolePermissionRule[] = [];
  for (const roleKey of ALL_ROLE_KEYS) {
    for (const permissionKey of ALL_PERMISSION_KEYS) {
      out.push({
        id: `${businessId}:${roleKey}:${permissionKey}`,
        businessId,
        roleKey,
        permissionKey,
        isAllowed: DEFAULT_ROLE_PERMISSIONS[roleKey][permissionKey],
      });
    }
  }
  return out;
}

/**
 * Mirrors PostgreSQL public.auth_has_permission(p_business_id, p_permission_key).
 * Owner & Admin always retain full access; when employee_rbac is disabled,
 * non-owner/admin roles are limited strictly to read-only ('documents.read').
 */
export function hasRolePermission(
  roleKey: RoleKey | undefined,
  permissionKey: PermissionKey,
  rules: RolePermissionRule[] | undefined,
  employeeRbacEnabled: boolean,
): boolean {
  const role: RoleKey = roleKey ?? 'owner';
  if (role === 'owner' || role === 'admin') {
    return true;
  }
  if (!employeeRbacEnabled) {
    return permissionKey === 'documents.read';
  }
  const explicit = rules?.find((r) => r.roleKey === role && r.permissionKey === permissionKey);
  if (explicit) {
    return explicit.isAllowed;
  }
  return Boolean(DEFAULT_ROLE_PERMISSIONS[role]?.[permissionKey]);
}

/**
 * Computes deterministic SHA-256 hex digest using WebCrypto (browser & Node 19+).
 */
export async function computeSha256Hex(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
