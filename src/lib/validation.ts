import Decimal from 'decimal.js';
import type {
  OneTimeRecipientSnapshot,
  PartyInput,
  ProjectCustomerMode,
  PurchaseBillLineItemInput,
  SalesLineItemInput,
  TaxRate,
  TaxRateInput,
} from '../types/openbiz';

export interface ValidationResult {
  isValid: boolean;
  fieldErrors: Record<string, string>;
  summaryErrors: string[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidEmail(value?: string | null): boolean {
  const trimmed = value?.trim() || '';
  if (!trimmed) return true;
  return EMAIL_RE.test(trimmed);
}

export function isValidIsoDate(value?: string | null): boolean {
  const trimmed = value?.trim() || '';
  if (!ISO_DATE_RE.test(trimmed)) return false;
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === trimmed;
}

function finalizeValidation(fieldErrors: Record<string, string>): ValidationResult {
  const summaryErrors = Array.from(new Set(Object.values(fieldErrors)));
  return {
    isValid: summaryErrors.length === 0,
    fieldErrors,
    summaryErrors,
  };
}

function validateLineTaxInputs(
  taxes: SalesLineItemInput['taxes'] | PurchaseBillLineItemInput['taxes'],
  lineNumber: number,
  fieldErrors: Record<string, string>,
): void {
  const list = taxes ?? [];
  const byId = new Map<string, NonNullable<typeof taxes>[number]>();
  for (const t of list) {
    if (t.taxRateId) byId.set(t.taxRateId, t);
  }
  for (const tax of list) {
    try {
      const pct = new Decimal(tax.ratePercent || 0);
      if (pct.lt(0) || pct.gt(100)) {
        fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Tax rates must be between 0% and 100%.`;
      }
      if ((tax.taxCategory === 'zero_rated' || tax.taxCategory === 'exempt') && !pct.eq(0)) {
        fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Zero-rated and exempt taxes must use a 0% rate.`;
      }
    } catch {
      fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Invalid tax rate percentage.`;
    }
    const isWht = Boolean(tax.isWithholding || tax.taxType === 'withholding' || tax.taxCategory === 'withholding');
    const base = tax.taxableBase ?? (tax.isCompound ? 'gross_with_preceding' : 'line_net');
    const isCompound = Boolean(tax.isCompound || base === 'gross_with_preceding');
    if (tax.taxType === 'inclusive' && (isCompound || base !== 'line_net')) {
      fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Inclusive taxes cannot be compound or depend on preceding taxes.`;
    }
    if (isWht && tax.taxType === 'inclusive') {
      fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Withholding taxes cannot be marked inclusive.`;
    }
    if (base === 'preceding_specific') {
      const currentOrder = tax.calculationOrder ?? 10;
      for (const pid of tax.precedingTaxIds ?? []) {
        if (tax.taxRateId && pid === tax.taxRateId) {
          fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: A tax cannot reference itself as a preceding tax.`;
          break;
        }
        const ref = byId.get(pid);
        if (ref) {
          const refWht = Boolean(ref.isWithholding || ref.taxType === 'withholding' || ref.taxCategory === 'withholding');
          if (refWht) {
            fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Preceding-specific tax base cannot reference a withholding tax.`;
            break;
          }
          if ((ref.calculationOrder ?? 10) >= currentOrder) {
            fieldErrors[`item_${lineNumber - 1}_taxes`] = `Line ${lineNumber}: Preceding-specific tax must reference taxes with a lower calculation order.`;
            break;
          }
        }
      }
    }
  }
}

export function validateSalesDocumentForm(params: {
  documentType: 'quotation' | 'invoice';
  recipientMode: 'customer' | 'one_time';
  partyId: string | null;
  recipientSnapshot?: OneTimeRecipientSnapshot | null;
  issueDate: string;
  secondaryDate?: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  items: SalesLineItemInput[];
}): ValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (params.recipientMode === 'customer') {
    if (!params.partyId?.trim()) {
      fieldErrors.partyId = 'Select an existing customer or switch to One-Time Recipient.';
    }
  } else {
    const rec = params.recipientSnapshot;
    if (!rec?.displayName?.trim()) {
      fieldErrors.recipientDisplayName = 'Recipient name is required for a one-time recipient.';
    }
    if (rec?.email?.trim() && !isValidEmail(rec.email)) {
      fieldErrors.recipientEmail = 'Enter a valid email address or leave Email blank.';
    }
  }

  if (!isValidIsoDate(params.issueDate)) {
    fieldErrors.issueDate = 'Enter a valid Issue Date.';
  }

  const secondaryLabel = params.documentType === 'quotation' ? 'Valid Until / Expiry Date' : 'Due Date';
  if (params.secondaryDate?.trim()) {
    if (!isValidIsoDate(params.secondaryDate)) {
      fieldErrors.secondaryDate = `Enter a valid ${secondaryLabel}.`;
    } else if (isValidIsoDate(params.issueDate) && params.secondaryDate < params.issueDate) {
      fieldErrors.secondaryDate = `${secondaryLabel} cannot be earlier than the Issue Date.`;
    }
  }

  if (!params.transactionCurrency?.trim()) {
    fieldErrors.transactionCurrency = 'Select a transaction currency.';
  }

  if (params.transactionCurrency !== params.baseCurrency) {
    try {
      const rate = new Decimal(params.exchangeRate || 0);
      if (rate.lte(0)) {
        fieldErrors.exchangeRate = 'Exchange rate must be greater than zero.';
      }
    } catch {
      fieldErrors.exchangeRate = 'Enter a valid numeric exchange rate greater than zero.';
    }
  }

  if (!params.items.length) {
    fieldErrors.items = 'Add at least one line item.';
  } else {
    params.items.forEach((item, idx) => {
      if (!item.description?.trim()) {
        fieldErrors[`item_${idx}_description`] = `Line ${idx + 1}: Item description is required.`;
      }
      try {
        const qty = new Decimal(item.quantity || 0);
        if (qty.lte(0)) {
          fieldErrors[`item_${idx}_quantity`] = `Line ${idx + 1}: Quantity must be greater than zero.`;
        }
      } catch {
        fieldErrors[`item_${idx}_quantity`] = `Line ${idx + 1}: Enter a valid quantity.`;
      }

      try {
        const price = new Decimal(item.unitPrice || 0);
        if (price.lt(0)) {
          fieldErrors[`item_${idx}_unitPrice`] = `Line ${idx + 1}: Unit price cannot be negative.`;
        }
      } catch {
        fieldErrors[`item_${idx}_unitPrice`] = `Line ${idx + 1}: Enter a valid unit price.`;
      }

      try {
        const disc = new Decimal(item.discountValue || 0);
        if (disc.lt(0)) {
          fieldErrors[`item_${idx}_discountValue`] = `Line ${idx + 1}: Discount cannot be negative.`;
        } else if (item.discountType === 'percent' && disc.gt(100)) {
          fieldErrors[`item_${idx}_discountValue`] = `Line ${idx + 1}: Percent discount cannot exceed 100%.`;
        }
      } catch {
        fieldErrors[`item_${idx}_discountValue`] = `Line ${idx + 1}: Enter a valid discount.`;
      }

      validateLineTaxInputs(item.taxes, idx + 1, fieldErrors);
    });
  }

  return finalizeValidation(fieldErrors);
}

export function validatePurchaseBillForm(params: {
  partyId: string;
  issueDate: string;
  dueDate?: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  items: PurchaseBillLineItemInput[];
}): ValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (!params.partyId?.trim()) {
    fieldErrors.partyId = 'Select a vendor.';
  }
  if (!isValidIsoDate(params.issueDate)) {
    fieldErrors.issueDate = 'Enter a valid Bill Date.';
  }
  if (params.dueDate?.trim()) {
    if (!isValidIsoDate(params.dueDate)) {
      fieldErrors.dueDate = 'Enter a valid Due Date.';
    } else if (isValidIsoDate(params.issueDate) && params.dueDate < params.issueDate) {
      fieldErrors.dueDate = 'Due Date cannot be earlier than the Bill Date.';
    }
  }
  if (!params.transactionCurrency?.trim()) {
    fieldErrors.transactionCurrency = 'Select a transaction currency.';
  }
  if (params.transactionCurrency !== params.baseCurrency) {
    try {
      const rate = new Decimal(params.exchangeRate || 0);
      if (rate.lte(0)) {
        fieldErrors.exchangeRate = 'Exchange rate must be greater than zero.';
      }
    } catch {
      fieldErrors.exchangeRate = 'Enter a valid numeric exchange rate greater than zero.';
    }
  }

  if (!params.items.length) {
    fieldErrors.items = 'Add at least one line item.';
  } else {
    params.items.forEach((item, idx) => {
      if (!item.description?.trim()) {
        fieldErrors[`item_${idx}_description`] = `Line ${idx + 1}: Item description is required.`;
      }
      try {
        const qty = new Decimal(item.quantity || 0);
        if (qty.lte(0)) {
          fieldErrors[`item_${idx}_quantity`] = `Line ${idx + 1}: Quantity must be greater than zero.`;
        }
      } catch {
        fieldErrors[`item_${idx}_quantity`] = `Line ${idx + 1}: Enter a valid quantity.`;
      }
      try {
        const cost = new Decimal(item.unitCost || 0);
        if (cost.lt(0)) {
          fieldErrors[`item_${idx}_unitCost`] = `Line ${idx + 1}: Unit cost cannot be negative.`;
        }
      } catch {
        fieldErrors[`item_${idx}_unitCost`] = `Line ${idx + 1}: Enter a valid unit cost.`;
      }
      try {
        const disc = new Decimal(item.discountValue || 0);
        if (disc.lt(0) || (item.discountType === 'percent' && disc.gt(100))) {
          fieldErrors[`item_${idx}_discountValue`] = `Line ${idx + 1}: Invalid discount value.`;
        }
      } catch {
        fieldErrors[`item_${idx}_discountValue`] = `Line ${idx + 1}: Enter a valid discount.`;
      }
      validateLineTaxInputs(item.taxes, idx + 1, fieldErrors);
    });
  }

  return finalizeValidation(fieldErrors);
}

export function validateTaxRateInput(input: TaxRateInput, existingTaxes: TaxRate[] = []): ValidationResult {
  const fieldErrors: Record<string, string> = {};
  if (!input.name?.trim()) {
    fieldErrors.name = 'Tax name is required.';
  }
  if (!input.code?.trim()) {
    fieldErrors.code = 'Tax code is required.';
  }
  try {
    const rate = new Decimal(input.ratePercent || 0);
    if (rate.lt(0) || rate.gt(100)) {
      fieldErrors.ratePercent = 'Tax rate must be between 0% and 100%.';
    }
    if ((input.taxCategory === 'zero_rated' || input.taxCategory === 'exempt') && !rate.eq(0)) {
      fieldErrors.ratePercent = 'Zero-rated and exempt taxes must use a 0% rate.';
    }
  } catch {
    fieldErrors.ratePercent = 'Enter a valid tax percentage.';
  }

  const isWithholding = Boolean(input.isWithholding || input.taxType === 'withholding' || input.taxCategory === 'withholding');
  const taxableBase = input.taxableBase ?? (input.isCompound ? 'gross_with_preceding' : 'line_net');
  const isCompound = Boolean(input.isCompound || taxableBase === 'gross_with_preceding');
  const currentOrder = typeof input.calculationOrder === 'number' && Number.isFinite(input.calculationOrder)
    ? Math.max(1, Math.round(input.calculationOrder))
    : 10;

  if (isWithholding && input.taxType === 'inclusive') {
    fieldErrors.taxType = 'Withholding taxes cannot use Inclusive behavior.';
  }
  if (input.taxType === 'inclusive' && (isCompound || taxableBase !== 'line_net')) {
    fieldErrors.taxableBase = 'Inclusive taxes must use Line Net Subtotal and cannot be compound.';
  }

  if (taxableBase === 'preceding_specific') {
    const ids = input.precedingTaxIds ?? [];
    if (ids.length === 0) {
      fieldErrors.precedingTaxIds = 'Select at least one preceding tax for a preceding-specific base.';
    } else if (input.id && ids.includes(input.id)) {
      fieldErrors.precedingTaxIds = 'A tax cannot reference itself as a preceding tax.';
    } else if (existingTaxes.length > 0) {
      const byId = new Map(existingTaxes.map((t) => [t.id, t]));
      for (const pid of ids) {
        const ref = byId.get(pid);
        if (!ref) {
          fieldErrors.precedingTaxIds = 'All preceding taxes must belong to the active business.';
          break;
        }
        if (ref.isWithholding || ref.taxType === 'withholding' || ref.taxCategory === 'withholding') {
          fieldErrors.precedingTaxIds = 'Preceding-specific tax base cannot reference withholding taxes.';
          break;
        }
        if (ref.calculationOrder >= currentOrder) {
          fieldErrors.precedingTaxIds = `Preceding taxes must have a calculation order strictly lower than ${currentOrder}.`;
          break;
        }
      }
      if (!fieldErrors.precedingTaxIds && input.id) {
        // Guard against transitive dependency cycles
        const visited = new Set<string>();
        const stack = [...ids];
        while (stack.length > 0) {
          const curr = stack.pop()!;
          if (curr === input.id) {
            fieldErrors.precedingTaxIds = 'Circular preceding tax dependency detected.';
            break;
          }
          if (visited.has(curr)) continue;
          visited.add(curr);
          const ref = byId.get(curr);
          if (ref) {
            for (const nextId of ref.precedingTaxIds ?? []) {
              stack.push(nextId);
            }
          }
        }
      }
    }
  }

  return finalizeValidation(fieldErrors);
}

export function validatePartyInput(input: PartyInput): ValidationResult {
  const fieldErrors: Record<string, string> = {};
  if (!input.displayName?.trim()) {
    fieldErrors.displayName = 'Display name is required.';
  }
  if (input.email?.trim() && !isValidEmail(input.email)) {
    fieldErrors.email = 'Enter a valid email address or leave Email blank.';
  }
  if (!input.roles.length) {
    fieldErrors.roles = 'Select at least one role (Customer or Vendor).';
  }
  return finalizeValidation(fieldErrors);
}

export function validateProjectRecipient(params: {
  customerMode: ProjectCustomerMode;
  partyId?: string | null;
  recipientSnapshot?: OneTimeRecipientSnapshot | null;
}): ValidationResult {
  const fieldErrors: Record<string, string> = {};
  if (params.customerMode === 'saved') {
    if (!params.partyId?.trim()) {
      fieldErrors.partyId = 'Choose a saved customer or switch to One-Time Customer or Internal Project.';
    }
  } else if (params.customerMode === 'one_time') {
    const rec = params.recipientSnapshot;
    if (!rec?.displayName?.trim()) {
      fieldErrors.recipientDisplayName = 'Display name is required for a one-time customer.';
    }
    if (rec?.email?.trim() && !isValidEmail(rec.email)) {
      fieldErrors.recipientEmail = 'Enter a valid email address or leave Email blank.';
    }
  }
  return finalizeValidation(fieldErrors);
}
