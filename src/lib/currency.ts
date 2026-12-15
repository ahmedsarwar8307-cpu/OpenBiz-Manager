import Decimal from 'decimal.js';
import type { CurrencyInfo, RoundingMode } from '../types/openbiz';

Decimal.set({ precision: 28 });

export const CURRENCIES: CurrencyInfo[] = [
  { code: 'PKR', name: 'Pakistani Rupee', symbol: 'Rs.', decimalPlaces: 2 },
  { code: 'USD', name: 'US Dollar', symbol: '$', decimalPlaces: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', decimalPlaces: 2 },
  { code: 'GBP', name: 'British Pound', symbol: '£', decimalPlaces: 2 },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', decimalPlaces: 0 },
  { code: 'KWD', name: 'Kuwaiti Dinar', symbol: 'KD', decimalPlaces: 3 },
  { code: 'BHD', name: 'Bahraini Dinar', symbol: 'BD', decimalPlaces: 3 },
  { code: 'OMR', name: 'Omani Rial', symbol: 'OMR', decimalPlaces: 3 },
  { code: 'AED', name: 'UAE Dirham', symbol: 'AED', decimalPlaces: 2 },
  { code: 'SAR', name: 'Saudi Riyal', symbol: 'SAR', decimalPlaces: 2 },
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', decimalPlaces: 2 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'CA$', decimalPlaces: 2 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimalPlaces: 2 },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', decimalPlaces: 2 },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥', decimalPlaces: 2 },
];

export function getCurrencyInfo(code: string): CurrencyInfo {
  const normalized = code.trim().toUpperCase();
  return (
    CURRENCIES.find((c) => c.code === normalized) ?? {
      code: normalized || 'USD',
      name: normalized || 'US Dollar',
      symbol: normalized || '$',
      decimalPlaces: 2,
    }
  );
}

export function getEffectiveDecimalPlaces(currencyCode: string, override?: number | null): number {
  if (typeof override === 'number' && override >= 0 && override <= 4) {
    return override;
  }
  return getCurrencyInfo(currencyCode).decimalPlaces;
}

function toDecimalRoundingMode(mode: RoundingMode): Decimal.Rounding {
  switch (mode) {
    case 'half_even':
      return Decimal.ROUND_HALF_EVEN;
    case 'half_down':
      return Decimal.ROUND_HALF_DOWN;
    case 'half_up':
    default:
      return Decimal.ROUND_HALF_UP;
  }
}

/**
 * Deterministic currency rounding matching PostgreSQL public.round_currency(NUMERIC, SMALLINT, TEXT).
 * Uses Decimal.js so Demo Mode and PostgreSQL behave identically across 0, 2, and 3+ decimal currencies.
 */
export function roundCurrency(
  amount: Decimal.Value,
  decimalPlaces: number,
  roundingMode: RoundingMode = 'half_up',
): Decimal {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
    throw new Error(`Unsupported decimal precision: ${decimalPlaces}`);
  }
  const d = new Decimal(amount || 0);
  return d.toDecimalPlaces(decimalPlaces, toDecimalRoundingMode(roundingMode));
}

export function roundToStorageString(
  amount: Decimal.Value,
  decimalPlaces: number,
  roundingMode: RoundingMode = 'half_up',
): string {
  return roundCurrency(amount, decimalPlaces, roundingMode).toFixed(decimalPlaces);
}

export function formatCurrency(
  amount: Decimal.Value,
  currencyCode: string,
  options?: {
    decimalPlacesOverride?: number | null;
    roundingMode?: RoundingMode;
    showCode?: boolean;
  },
): string {
  const info = getCurrencyInfo(currencyCode);
  const decimals = getEffectiveDecimalPlaces(info.code, options?.decimalPlacesOverride);
  const rounded = roundCurrency(amount, decimals, options?.roundingMode ?? 'half_up');
  const isNegative = rounded.isNegative();
  const absFixed = rounded.abs().toFixed(decimals);
  const [intPart, fracPart] = absFixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const numericStr = fracPart !== undefined ? `${formattedInt}.${fracPart}` : formattedInt;
  const prefix = isNegative ? '-' : '';
  const symbolPart = options?.showCode ? `${info.code} ` : `${info.symbol} `;
  return `${prefix}${symbolPart}${numericStr}`;
}

export function parseNumericInput(raw: string): string | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned) return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return new Decimal(cleaned).toString();
}
