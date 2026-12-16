import Decimal from 'decimal.js';
import type {
  OneTimeRecipientSnapshot,
  PartyInput,
  PurchaseBillLineItemInput,
  SalesLineItemInput,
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

      for (const tax of item.taxes ?? []) {
        try {
          const pct = new Decimal(tax.ratePercent || 0);
          if (pct.lt(0) || pct.gt(100)) {
            fieldErrors[`item_${idx}_taxes`] = `Line ${idx + 1}: Tax rates must be between 0% and 100%.`;
          }
        } catch {
          fieldErrors[`item_${idx}_taxes`] = `Line ${idx + 1}: Invalid tax rate percentage.`;
        }
      }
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
    });
  }

  return finalizeValidation(fieldErrors);
}

export function validateTaxRateInput(input: TaxRateInput): ValidationResult {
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
  if (input.taxableBase === 'preceding_specific' && (!input.precedingTaxIds || input.precedingTaxIds.length === 0)) {
    fieldErrors.precedingTaxIds = 'Select at least one preceding tax for a preceding-specific base.';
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
