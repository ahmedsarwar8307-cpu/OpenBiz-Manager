import React, { useCallback, useEffect, useState } from 'react';
import { Check, Edit2, Plus, Power, RotateCcw, Star, Trash2, Upload } from 'lucide-react';
import { AuditBackupPanel } from '../components/AuditBackupPanel';
import { TeamRbacPanel } from '../components/TeamRbacPanel';
import { demoStore } from '../data/demoStore';
import type { OpenBizRepository } from '../data/repository';
import { CURRENCIES, formatCurrency, getCurrencyInfo, getEffectiveDecimalPlaces } from '../lib/currency';
import { isValidEmail, validateTaxRateInput } from '../lib/validation';
import {
  MODULE_DEFINITIONS,
  type BusinessWorkspaceSnapshot,
  type DocumentAsset,
  type DocumentSequence,
  type DocumentTemplate,
  type ModuleKey,
  type RoundingMode,
  type StampSignaturePlacement,
  type TaxCategory,
  type TaxableBase,
  type TaxRate,
  type TaxType,
  type WorkspaceMode,
} from '../types/openbiz';

export type SettingsTab = 'profile' | 'currency_taxes' | 'sequences_terms' | 'assets' | 'modules' | 'rbac' | 'audit_backup';

interface SettingsViewProps {
  mode: WorkspaceMode;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  initialTab?: SettingsTab;
  initialTabToken?: number;
  onRefresh: () => Promise<void>;
  onResetDemo?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  mode,
  repo,
  snapshot,
  initialTab = 'profile',
  initialTabToken = 0,
  onRefresh,
  onResetDemo,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Business Profile state
  const [name, setName] = useState(snapshot.business.name);
  const [legalName, setLegalName] = useState(snapshot.business.legalName || '');
  const [businessType, setBusinessType] = useState(snapshot.business.businessType);
  const [email, setEmail] = useState(snapshot.business.email || '');
  const [phone, setPhone] = useState(snapshot.business.phone || '');
  const [website, setWebsite] = useState(snapshot.business.website || '');
  const [taxRegNo, setTaxRegNo] = useState(snapshot.business.taxRegistrationNo || '');
  const [countryCode, setCountryCode] = useState(snapshot.business.countryCode);
  const [timezone, setTimezone] = useState(snapshot.business.timezone);
  const [addressLine1, setAddressLine1] = useState(snapshot.settings.addressLine1 || '');
  const [city, setCity] = useState(snapshot.settings.city || '');
  const [postalCode, setPostalCode] = useState(snapshot.settings.postalCode || '');

  // Currency & Rounding state
  const [defaultCurrency, setDefaultCurrency] = useState(snapshot.business.defaultCurrency);
  const [roundingMode, setRoundingMode] = useState<RoundingMode>(snapshot.settings.roundingMode);
  const [decimalOverride, setDecimalOverride] = useState<string>(
    snapshot.settings.decimalPlacesOverride !== null ? String(snapshot.settings.decimalPlacesOverride) : '',
  );
  const [dateFormat, setDateFormat] = useState(snapshot.settings.dateFormat);

  // Terms state
  const [quoteTerms, setQuoteTerms] = useState(snapshot.settings.defaultQuotationTerms);
  const [invoiceTerms, setInvoiceTerms] = useState(snapshot.settings.defaultInvoiceTerms);

  // Tax creation / editing form
  const [editingTaxId, setEditingTaxId] = useState<string | null>(null);
  const [taxName, setTaxName] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [taxPercent, setTaxPercent] = useState('0');
  const [taxCategory, setTaxCategory] = useState<TaxCategory>('standard');
  const [taxType, setTaxType] = useState<TaxType>('exclusive');
  const [taxableBase, setTaxableBase] = useState<TaxableBase>('line_net');
  const [taxOrder, setTaxOrder] = useState('10');
  const [precedingTaxIds, setPrecedingTaxIds] = useState<string[]>([]);
  const [taxDefault, setTaxDefault] = useState(false);
  const [taxActive, setTaxActive] = useState(true);
  const [taxFieldErrors, setTaxFieldErrors] = useState<Record<string, string>>({});
  const [profileFieldErrors, setProfileFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, initialTabToken]);

  useEffect(() => {
    setName(snapshot.business.name);
    setLegalName(snapshot.business.legalName || '');
    setBusinessType(snapshot.business.businessType);
    setEmail(snapshot.business.email || '');
    setPhone(snapshot.business.phone || '');
    setWebsite(snapshot.business.website || '');
    setTaxRegNo(snapshot.business.taxRegistrationNo || '');
    setCountryCode(snapshot.business.countryCode);
    setTimezone(snapshot.business.timezone);
    setAddressLine1(snapshot.settings.addressLine1 || '');
    setCity(snapshot.settings.city || '');
    setPostalCode(snapshot.settings.postalCode || '');
    setDefaultCurrency(snapshot.business.defaultCurrency);
    setRoundingMode(snapshot.settings.roundingMode);
    setDecimalOverride(
      snapshot.settings.decimalPlacesOverride !== null ? String(snapshot.settings.decimalPlacesOverride) : '',
    );
    setDateFormat(snapshot.settings.dateFormat);
    setQuoteTerms(snapshot.settings.defaultQuotationTerms);
    setInvoiceTerms(snapshot.settings.defaultInvoiceTerms);
  }, [snapshot]);

  const showSuccess = useCallback((msg: string) => {
    setErrorMsg(null);
    setStatusMsg(msg);
  }, []);

  const showError = useCallback((err: unknown) => {
    setStatusMsg(null);
    setErrorMsg(err instanceof Error ? err.message : 'Operation failed.');
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = 'Business Name is required.';
    if (email.trim() && !isValidEmail(email)) {
      errs.email = 'Enter a valid Email address or leave Email blank.';
    }
    setProfileFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      showError(new Error(Object.values(errs)[0]));
      return;
    }
    setSaving(true);
    try {
      await repo.updateBusinessProfile(
        snapshot.business.id,
        {
          name: name.trim(),
          legalName: legalName.trim() || null,
          businessType,
          email: email.trim() || null,
          phone: phone.trim() || null,
          website: website.trim() || null,
          taxRegistrationNo: taxRegNo.trim() || null,
          countryCode: countryCode.trim().toUpperCase(),
          timezone: timezone.trim(),
          defaultCurrency,
        },
        {
          dateFormat,
          roundingMode,
          decimalPlacesOverride: decimalOverride === '' ? null : Number(decimalOverride),
          addressLine1: addressLine1.trim() || null,
          city: city.trim() || null,
          postalCode: postalCode.trim() || null,
          defaultQuotationTerms: quoteTerms,
          defaultInvoiceTerms: invoiceTerms,
        },
      );
      await onRefresh();
      showSuccess('Business settings saved.');
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const resetTaxForm = () => {
    setEditingTaxId(null);
    setTaxName('');
    setTaxCode('');
    setTaxPercent('0');
    setTaxCategory('standard');
    setTaxType('exclusive');
    setTaxableBase('line_net');
    setTaxOrder(String((snapshot.taxRates.length + 1) * 10));
    setPrecedingTaxIds([]);
    setTaxDefault(false);
    setTaxActive(true);
    setTaxFieldErrors({});
  };

  const handleEditTaxRate = (t: TaxRate) => {
    setEditingTaxId(t.id);
    setTaxName(t.name);
    setTaxCode(t.code);
    setTaxPercent(t.ratePercent);
    setTaxCategory(t.taxCategory);
    setTaxType(t.taxType);
    setTaxableBase(t.taxableBase);
    setTaxOrder(String(t.calculationOrder));
    setPrecedingTaxIds(t.precedingTaxIds ?? []);
    setTaxDefault(t.isDefault);
    setTaxActive(t.isActive);
    setTaxFieldErrors({});
    setErrorMsg(null);
  };

  const handleSaveTaxRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const isWithholding = taxCategory === 'withholding' || taxType === 'withholding';
    const isZero = taxCategory === 'zero_rated' || taxCategory === 'exempt';
    const payload = {
      id: editingTaxId ?? undefined,
      name: taxName.trim(),
      code: taxCode.trim().toUpperCase(),
      ratePercent: isZero ? '0' : taxPercent,
      taxCategory,
      taxType: isWithholding ? ('withholding' as TaxType) : taxType,
      taxableBase,
      calculationOrder: Math.max(1, Math.round(Number(taxOrder) || 10)),
      precedingTaxIds: taxableBase === 'preceding_specific' ? precedingTaxIds : [],
      isCompound: taxableBase === 'gross_with_preceding',
      isWithholding,
      isDefault: taxDefault,
      isActive: taxActive,
    };
    const validation = validateTaxRateInput(payload, snapshot.taxRates);
    setTaxFieldErrors(validation.fieldErrors);
    if (!validation.isValid) {
      showError(new Error(validation.summaryErrors.join(' ')));
      return;
    }
    setSaving(true);
    try {
      await repo.upsertTaxRate(snapshot.business.id, payload);
      resetTaxForm();
      await onRefresh();
      showSuccess(editingTaxId ? 'Tax rate updated. Previously issued documents remain unchanged.' : 'Tax rate added.');
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickTaxToggleActive = async (t: TaxRate) => {
    setSaving(true);
    try {
      await repo.upsertTaxRate(snapshot.business.id, {
        id: t.id,
        name: t.name,
        code: t.code,
        ratePercent: t.ratePercent,
        taxCategory: t.taxCategory,
        taxType: t.taxType,
        taxableBase: t.taxableBase,
        calculationOrder: t.calculationOrder,
        precedingTaxIds: t.precedingTaxIds,
        isCompound: t.isCompound,
        isWithholding: t.isWithholding,
        isDefault: t.isDefault,
        isActive: !t.isActive,
      });
      await onRefresh();
      showSuccess(`${t.name} ${!t.isActive ? 'activated' : 'deactivated'}.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickTaxSetDefault = async (t: TaxRate) => {
    setSaving(true);
    try {
      await repo.upsertTaxRate(snapshot.business.id, {
        id: t.id,
        name: t.name,
        code: t.code,
        ratePercent: t.ratePercent,
        taxCategory: t.taxCategory,
        taxType: t.taxType,
        taxableBase: t.taxableBase,
        calculationOrder: t.calculationOrder,
        precedingTaxIds: t.precedingTaxIds,
        isCompound: t.isCompound,
        isWithholding: t.isWithholding,
        isDefault: !t.isDefault,
        isActive: t.isActive,
      });
      await onRefresh();
      showSuccess(!t.isDefault ? `${t.name} set as default tax.` : `Cleared default flag on ${t.name}.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleModule = async (moduleKey: ModuleKey, nextEnabled: boolean) => {
    setSaving(true);
    try {
      await repo.setModuleEnabled(snapshot.business.id, moduleKey, nextEnabled);
      await onRefresh();
      showSuccess(`Module updated. Historical records remain preserved.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateSequence = async (seq: DocumentSequence, prefix: string, nextNumber: number, padding: number, resetPolicy: DocumentSequence['resetPolicy']) => {
    setSaving(true);
    try {
      await repo.updateSequence(snapshot.business.id, seq.id, {
        prefix,
        nextNumber,
        padding,
        resetPolicy,
      });
      await onRefresh();
      showSuccess(`Sequence for ${seq.documentType} updated.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleAssetUpload = async (assetType: DocumentAsset['assetType'], file: File | null) => {
    if (!file) return;
    if (file.size > 1_500_000) {
      showError('Please upload an image under 1.5 MB to conserve storage.');
      return;
    }
    setSaving(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      await repo.saveAsset(snapshot.business.id, {
        assetType,
        fileName: file.name,
        mimeType: file.type || 'image/png',
        fileSizeBytes: file.size,
        previewDataUrl: dataUrl,
      });
      await onRefresh();
      showSuccess(`Uploaded ${assetType.replace('_', ' ')}.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTemplateIdentity = async (
    tmpl: DocumentTemplate,
    patch: Partial<
      Pick<
        DocumentTemplate,
        | 'layoutKey'
        | 'showLogo'
        | 'showLetterhead'
        | 'showStamp'
        | 'showSignature'
        | 'headerConfig'
        | 'footerConfig'
        | 'marginTopMm'
        | 'marginRightMm'
        | 'marginBottomMm'
        | 'marginLeftMm'
        | 'stampPlacement'
        | 'signaturePlacement'
      >
    >,
  ) => {
    setSaving(true);
    try {
      await repo.saveDocumentTemplate(snapshot.business.id, tmpl.id, patch);
      await onRefresh();
      showSuccess(`Updated ${tmpl.documentType} branding & layout settings.`);
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const effectiveDecimals = getEffectiveDecimalPlaces(
    defaultCurrency,
    decimalOverride === '' ? null : Number(decimalOverride),
  );
  const currencyMeta = getCurrencyInfo(defaultCurrency);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Business Settings</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Configure business identity, currency precision, taxes, numbering sequences, branding &amp; document layouts, and optional modules.
          </p>
        </div>
        {mode === 'demo' ? (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300">
              Demo Storage: {demoStore.getStorageHealth().backend === 'indexeddb' ? 'IndexedDB Ready' : 'Memory Fallback'}
            </span>
            {onResetDemo ? (
              <button
                type="button"
                onClick={onResetDemo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo Data
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
        {(
          [
            ['profile', 'Business Profile'],
            ['currency_taxes', 'Currency & Taxes'],
            ['sequences_terms', 'Numbering & Terms'],
            ['assets', 'Branding & Identity'],
            ['modules', 'Modules'],
            ['rbac', 'Team & RBAC'],
            ['audit_backup', 'Audit Log & Backup'],
          ] as Array<[SettingsTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {statusMsg ? (
        <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/60 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <Check className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      ) : null}
      {errorMsg ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      ) : null}

      {/* Tab 1: Profile */}
      {tab === 'profile' ? (
        <form onSubmit={handleSaveProfile} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Business Name *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={`w-full rounded-lg border px-3 py-2 text-sm bg-white dark:bg-slate-950 ${
                  profileFieldErrors.name ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {profileFieldErrors.name ? (
                <p className="mt-1 text-[11px] text-red-600">{profileFieldErrors.name}</p>
              ) : null}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Legal Name</label>
              <input
                type="text"
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Business Type</label>
              <select
                value={businessType}
                onChange={(e) => setBusinessType(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="general">General Business</option>
                <option value="wholesale_and_services">Wholesale &amp; Services</option>
                <option value="consulting">Consulting / Professional Services</option>
                <option value="retail">Retail &amp; Trading</option>
                <option value="contracting">Contracting &amp; Projects</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Tax Registration No.</label>
              <input
                type="text"
                value={taxRegNo}
                onChange={(e) => setTaxRegNo(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Email (optional)</label>
              <input
                type="text"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={`w-full rounded-lg border px-3 py-2 text-sm bg-white dark:bg-slate-950 ${
                  profileFieldErrors.email ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                }`}
              />
              {profileFieldErrors.email ? (
                <p className="mt-1 text-[11px] text-red-600">{profileFieldErrors.email}</p>
              ) : null}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Website</label>
              <input
                type="text"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Country (ISO2)</label>
                <input
                  type="text"
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Timezone</label>
                <input
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-1">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Street Address</label>
                <input
                  type="text"
                  value={addressLine1}
                  onChange={(e) => setAddressLine1(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Postal Code</label>
                <input
                  type="text"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>
            </div>
          </div>
          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
            >
              {saving ? 'Saving...' : 'Save Business Profile'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Tab 2: Currency & Taxes */}
      {tab === 'currency_taxes' ? (
        <div className="space-y-6">
          <form onSubmit={handleSaveProfile} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Currency, Decimal Precision &amp; Rounding
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Base Currency</label>
                <select
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name} ({c.decimalPlaces} dp)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Rounding Rule</label>
                <select
                  value={roundingMode}
                  onChange={(e) => setRoundingMode(e.target.value as RoundingMode)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="half_up">Half Up (Standard Commercial)</option>
                  <option value="half_even">Half Even (Banker&apos;s Rounding)</option>
                  <option value="half_down">Half Down</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Decimal Override</label>
                <select
                  value={decimalOverride}
                  onChange={(e) => setDecimalOverride(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="">Currency Default ({currencyMeta.decimalPlaces} dp)</option>
                  <option value="0">0 decimals</option>
                  <option value="2">2 decimals</option>
                  <option value="3">3 decimals</option>
                  <option value="4">4 decimals</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Date Format</label>
                <select
                  value={dateFormat}
                  onChange={(e) => setDateFormat(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                </select>
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
              <span>
                Rounding Preview ({effectiveDecimals} decimals, {roundingMode}):{' '}
                <strong className="tabular-nums-mono text-slate-900 dark:text-slate-100">
                  {formatCurrency('1234.5655', defaultCurrency, {
                    decimalPlacesOverride: decimalOverride === '' ? null : Number(decimalOverride),
                    roundingMode,
                  })}
                </strong>
              </span>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white"
              >
                Save Currency Settings
              </button>
            </div>
          </form>

          {/* Tax Rates */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Configurable Tax Rates</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure VAT/GST, service taxes, additional compound levies, zero-rated/exempt rates, and withholding deductions. Editing a tax rate never mutates previously issued documents.
                </p>
              </div>
              {editingTaxId ? (
                <button
                  type="button"
                  onClick={resetTaxForm}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Cancel Edit
                </button>
              ) : null}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Code</th>
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Category</th>
                    <th className="py-2 pr-3 font-medium">Calculation</th>
                    <th className="py-2 pr-3 font-medium text-right">Order</th>
                    <th className="py-2 pr-3 font-medium text-right">Rate (%)</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {[...snapshot.taxRates]
                    .sort((a, b) => a.calculationOrder - b.calculationOrder || a.code.localeCompare(b.code))
                    .map((t) => (
                      <tr key={t.id} className={!t.isActive ? 'opacity-60' : ''}>
                        <td className="py-2.5 pr-3 font-medium tabular-nums-mono whitespace-nowrap">
                          {t.code}
                          {t.isDefault ? (
                            <span className="ml-1.5 rounded bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 px-1.5 py-0.5 text-[10px] text-blue-700 dark:text-blue-300">
                              Default
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 pr-3">{t.name}</td>
                        <td className="py-2.5 pr-3 capitalize text-slate-600 dark:text-slate-400">
                          {t.taxCategory.replace('_', ' ')}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-400">
                          <span className="capitalize">{t.taxType}</span> ·{' '}
                          <span className="text-[11px]">{t.taxableBase.replace(/_/g, ' ')}</span>
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums-mono">{t.calculationOrder}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums-mono font-medium">
                          {Number(t.ratePercent)}%
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`text-[11px] font-medium ${
                              t.isActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {t.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="Edit tax rate"
                              onClick={() => handleEditTaxRate(t)}
                              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title={t.isDefault ? 'Clear default tax' : 'Set as default tax'}
                              disabled={saving}
                              onClick={() => handleQuickTaxSetDefault(t)}
                              className={`p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 ${
                                t.isDefault ? 'text-amber-500' : 'text-slate-400'
                              }`}
                            >
                              <Star className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title={t.isActive ? 'Deactivate tax rate' : 'Activate tax rate'}
                              disabled={saving}
                              onClick={() => handleQuickTaxToggleActive(t)}
                              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Power className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <form
              onSubmit={handleSaveTaxRate}
              noValidate
              className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3"
            >
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                {editingTaxId ? 'Edit Tax Rate' : 'Add Tax Rate'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-start">
                <div className="lg:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Tax Name *</label>
                  <input
                    type="text"
                    value={taxName}
                    onChange={(e) => setTaxName(e.target.value)}
                    placeholder="VAT Standard / WHT Services"
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs ${
                      taxFieldErrors.name ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {taxFieldErrors.name ? (
                    <p className="mt-1 text-[11px] text-red-600">{taxFieldErrors.name}</p>
                  ) : null}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Code *</label>
                  <input
                    type="text"
                    value={taxCode}
                    onChange={(e) => setTaxCode(e.target.value.toUpperCase())}
                    placeholder="GST-18"
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs uppercase ${
                      taxFieldErrors.code ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {taxFieldErrors.code ? (
                    <p className="mt-1 text-[11px] text-red-600">{taxFieldErrors.code}</p>
                  ) : null}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Rate % *</label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0"
                    max="100"
                    disabled={taxCategory === 'zero_rated' || taxCategory === 'exempt'}
                    value={taxCategory === 'zero_rated' || taxCategory === 'exempt' ? '0' : taxPercent}
                    onChange={(e) => setTaxPercent(e.target.value)}
                    className={`w-full rounded-lg border bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono disabled:opacity-60 ${
                      taxFieldErrors.ratePercent ? 'border-red-500' : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  {taxFieldErrors.ratePercent ? (
                    <p className="mt-1 text-[11px] text-red-600">{taxFieldErrors.ratePercent}</p>
                  ) : null}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Category</label>
                  <select
                    value={taxCategory}
                    onChange={(e) => {
                      const next = e.target.value as TaxCategory;
                      setTaxCategory(next);
                      if (next === 'withholding') setTaxType('withholding');
                      else if (taxType === 'withholding') setTaxType('exclusive');
                      if (next === 'zero_rated' || next === 'exempt') setTaxPercent('0');
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  >
                    <option value="standard">Standard</option>
                    <option value="vat_gst">VAT / GST</option>
                    <option value="service">Service Tax</option>
                    <option value="additional">Additional / Surcharge</option>
                    <option value="withholding">Withholding Deduction</option>
                    <option value="zero_rated">Zero-Rated (0%)</option>
                    <option value="exempt">Exempt (0%)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Behavior</label>
                  <select
                    value={taxType}
                    disabled={taxCategory === 'withholding'}
                    onChange={(e) => {
                      const next = e.target.value as TaxType;
                      setTaxType(next);
                      if (next === 'withholding') {
                        setTaxCategory('withholding');
                      } else if (next === 'inclusive') {
                        setTaxableBase('line_net');
                        setPrecedingTaxIds([]);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-60"
                  >
                    <option value="exclusive">Exclusive (Added)</option>
                    <option value="inclusive">Inclusive (Backed Out)</option>
                    <option value="withholding">Withholding (Deducted)</option>
                  </select>
                  {taxFieldErrors.taxType ? (
                    <p className="mt-1 text-[11px] text-red-600">{taxFieldErrors.taxType}</p>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Taxable Base</label>
                  <select
                    value={taxType === 'inclusive' ? 'line_net' : taxableBase}
                    disabled={taxType === 'inclusive'}
                    onChange={(e) => setTaxableBase(e.target.value as TaxableBase)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs disabled:opacity-60"
                  >
                    <option value="line_net">Line Net Subtotal</option>
                    <option value="gross_with_preceding">Compound (Subtotal + Preceding Taxes)</option>
                    <option value="preceding_specific">Specific Preceding Taxes + Net</option>
                  </select>
                  {taxType === 'inclusive' ? (
                    <p className="mt-1 text-[11px] text-slate-500">Inclusive taxes apply only on Line Net Subtotal.</p>
                  ) : null}
                  {taxFieldErrors.taxableBase ? (
                    <p className="mt-1 text-[11px] text-red-600">{taxFieldErrors.taxableBase}</p>
                  ) : null}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Calculation Order</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={taxOrder}
                    onChange={(e) => setTaxOrder(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs tabular-nums-mono"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4 pt-5 text-xs text-slate-700 dark:text-slate-300">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={taxDefault} onChange={(e) => setTaxDefault(e.target.checked)} />
                    Default Tax
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={taxActive} onChange={(e) => setTaxActive(e.target.checked)} />
                    Active
                  </label>
                </div>
                <div className="pt-5 flex justify-end gap-2">
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {editingTaxId ? 'Update Tax Rate' : 'Add Tax Rate'}
                  </button>
                </div>
              </div>

              {taxableBase === 'preceding_specific' && taxType !== 'inclusive' ? (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2">
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Select Preceding Non-Withholding Taxes (Order &lt; {Math.max(1, Math.round(Number(taxOrder) || 10))}) *
                  </div>
                  <div className="flex flex-wrap gap-3 text-xs">
                    {(() => {
                      const currentOrder = Math.max(1, Math.round(Number(taxOrder) || 10));
                      const eligible = snapshot.taxRates.filter(
                        (t) =>
                          t.id !== editingTaxId &&
                          !t.isWithholding &&
                          t.taxType !== 'withholding' &&
                          t.taxCategory !== 'withholding' &&
                          t.calculationOrder < currentOrder,
                      );
                      if (eligible.length === 0) {
                        return (
                          <span className="text-slate-500">
                            No earlier non-withholding taxes exist. Raise Calculation Order above an existing tax.
                          </span>
                        );
                      }
                      return eligible.map((t) => {
                        const checked = precedingTaxIds.includes(t.id);
                        return (
                          <label key={t.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setPrecedingTaxIds((prev) =>
                                  e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id),
                                )
                              }
                            />
                            <span>
                              #{t.calculationOrder} {t.code} ({Number(t.ratePercent)}%)
                            </span>
                          </label>
                        );
                      });
                    })()}
                  </div>
                  {taxFieldErrors.precedingTaxIds ? (
                    <p className="text-[11px] text-red-600">{taxFieldErrors.precedingTaxIds}</p>
                  ) : null}
                </div>
              ) : null}
            </form>
          </div>
        </div>
      ) : null}

      {/* Tab 3: Sequences & Terms */}
      {tab === 'sequences_terms' ? (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Document Numbering Sequences</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Document Type</th>
                    <th className="py-2 pr-4 font-medium">Prefix</th>
                    <th className="py-2 pr-4 font-medium">Next #</th>
                    <th className="py-2 pr-4 font-medium">Padding</th>
                    <th className="py-2 pr-4 font-medium">Reset Policy</th>
                    <th className="py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {snapshot.sequences.map((seq) => (
                    <SequenceRow key={seq.id} seq={seq} saving={saving} onSave={handleUpdateSequence} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <form onSubmit={handleSaveProfile} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Default Document Terms</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Default Quotation Terms</label>
                <textarea
                  rows={4}
                  value={quoteTerms}
                  onChange={(e) => setQuoteTerms(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Default Invoice Terms</label>
                <textarea
                  rows={4}
                  value={invoiceTerms}
                  onChange={(e) => setInvoiceTerms(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white">
                Save Default Terms
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Tab 4: Branding & Document Identity */}
      {tab === 'assets' ? (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Business Brand Assets
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Upload your logo, letterhead banner, transparent PNG digital e-stamp, and authorized signature. Assets are isolated per business and rendered in print previews and server PDFs.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {(
                [
                  {
                    type: 'logo',
                    title: 'Business Logo',
                    hint: 'Square or horizontal PNG/JPEG shown in the document header.',
                    checkerboard: false,
                  },
                  {
                    type: 'letterhead',
                    title: 'Business Letterhead',
                    hint: 'Full-width header banner (PNG/JPEG) placed above the document header.',
                    checkerboard: false,
                  },
                  {
                    type: 'e_stamp',
                    title: 'Digital / E-Stamp',
                    hint: 'Supports transparent PNG alpha channels for clean overlay on documents.',
                    checkerboard: true,
                  },
                  {
                    type: 'signature',
                    title: 'Authorized Signature',
                    hint: 'Signature PNG/JPEG displayed in the selected signature slot.',
                    checkerboard: true,
                  },
                ] as Array<{
                  type: DocumentAsset['assetType'];
                  title: string;
                  hint: string;
                  checkerboard: boolean;
                }>
              ).map(({ type, title, hint, checkerboard }) => {
                const existing = snapshot.assets.find((a) => a.assetType === type && a.isActive);
                return (
                  <div
                    key={type}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-4 flex flex-col justify-between space-y-3"
                  >
                    <div>
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{hint}</p>

                      {existing?.previewDataUrl ? (
                        <div
                          className={`mt-3 rounded-lg border border-slate-200 dark:border-slate-700 p-3 flex items-center justify-center h-28 ${
                            checkerboard
                              ? 'checkerboard-surface'
                              : 'bg-white dark:bg-slate-900'
                          }`}
                        >
                          <img
                            src={existing.previewDataUrl}
                            alt={title}
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                      ) : (
                        <div className="mt-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 h-28 flex items-center justify-center text-[11px] text-slate-400 px-3 text-center">
                          {existing ? `${existing.fileName} (stored)` : 'No image uploaded'}
                        </div>
                      )}

                      {existing ? (
                        <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 gap-2">
                          <span className="truncate">{existing.fileName}</span>
                          <span className="tabular-nums-mono shrink-0">
                            {(existing.fileSizeBytes / 1024).toFixed(1)} KB
                          </span>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="flex-1 cursor-pointer inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <Upload className="h-3.5 w-3.5" />
                        <span>{existing ? 'Replace' : 'Upload PNG/JPG'}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const selected = e.target.files?.[0] ?? null;
                            e.target.value = '';
                            handleAssetUpload(type, selected);
                          }}
                        />
                      </label>
                      {existing ? (
                        <button
                          type="button"
                          disabled={saving}
                          aria-label={`Remove ${title}`}
                          onClick={async () => {
                            setSaving(true);
                            try {
                              await repo.removeAsset(snapshot.business.id, existing.id);
                              await onRefresh();
                              showSuccess(`Removed ${title}.`);
                            } catch (err) {
                              showError(err);
                            } finally {
                              setSaving(false);
                            }
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-50"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {(['quotation', 'invoice'] as const).map((docType) => {
              const tmpl =
                snapshot.templates.find((t) => t.documentType === docType && t.isDefault) ??
                snapshot.templates.find((t) => t.documentType === docType);
              if (!tmpl) return null;
              return (
                <TemplateIdentityEditor
                  key={tmpl.id}
                  template={tmpl}
                  saving={saving}
                  onSave={(patch) => handleSaveTemplateIdentity(tmpl, patch)}
                />
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Tab 5: Modules */}
      {tab === 'modules' ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Modular Feature Activation</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Disabling an optional module hides its navigation and blocks unauthorized new writes at the database layer while preserving all historical records intact.
            </p>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {MODULE_DEFINITIONS.map((def) => {
              const stateMod = snapshot.modules.find((m) => m.moduleKey === def.key);
              const isEnabled = stateMod?.isEnabled ?? def.defaultEnabled;
              return (
                <div key={def.key} className="py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {def.label}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {def.description}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                      {def.isCore ? 'Core (Always On)' : `Optional · Default ${def.defaultEnabled ? 'Enabled' : 'Disabled'}`}
                      {def.dependsOn.length > 0 ? ` · Depends on ${def.dependsOn.join(', ')}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving || def.isCore}
                    onClick={() => handleToggleModule(def.key, !isEnabled)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isEnabled
                        ? 'bg-slate-900 dark:bg-blue-600 text-white'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    } ${def.isCore ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    {def.isCore ? 'Core' : isEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Tab 6: Team & RBAC */}
      {tab === 'rbac' ? (
        <TeamRbacPanel
          mode={mode}
          repo={repo}
          snapshot={snapshot}
          onRefresh={onRefresh}
          onSuccess={showSuccess}
          onError={showError}
        />
      ) : null}

      {/* Tab 7: Audit Log & Backup */}
      {tab === 'audit_backup' ? (
        <AuditBackupPanel
          mode={mode}
          repo={repo}
          snapshot={snapshot}
          onRefresh={onRefresh}
          onSuccess={showSuccess}
          onError={showError}
        />
      ) : null}
    </div>
  );
};

const PLACEMENT_OPTIONS: Array<{ value: StampSignaturePlacement; label: string }> = [
  { value: 'totals_left', label: 'Left of Totals (Notes Column)' },
  { value: 'totals_right', label: 'Right below Totals' },
  { value: 'footer_left', label: 'Bottom Left Signature Block' },
  { value: 'footer_right', label: 'Bottom Right Signature Block' },
];

const TemplateIdentityEditor: React.FC<{
  template: DocumentTemplate;
  saving: boolean;
  onSave: (
    patch: Partial<
      Pick<
        DocumentTemplate,
        | 'layoutKey'
        | 'showLogo'
        | 'showLetterhead'
        | 'showStamp'
        | 'showSignature'
        | 'headerConfig'
        | 'footerConfig'
        | 'marginTopMm'
        | 'marginRightMm'
        | 'marginBottomMm'
        | 'marginLeftMm'
        | 'stampPlacement'
        | 'signaturePlacement'
      >
    >,
  ) => Promise<void>;
}> = ({ template, saving, onSave }) => {
  const [layoutKey, setLayoutKey] = useState(template.layoutKey);
  const [showLogo, setShowLogo] = useState(template.showLogo);
  const [showLetterhead, setShowLetterhead] = useState(template.showLetterhead);
  const [showStamp, setShowStamp] = useState(template.showStamp);
  const [showSignature, setShowSignature] = useState(template.showSignature);
  const [customHeading, setCustomHeading] = useState(template.headerConfig?.customHeading ?? '');
  const [subtitleText, setSubtitleText] = useState(template.headerConfig?.subtitleText ?? '');
  const [showTaxId, setShowTaxId] = useState(template.headerConfig?.showTaxId ?? true);
  const [showContact, setShowContact] = useState(template.headerConfig?.showContact ?? true);
  const [showCountry, setShowCountry] = useState(template.headerConfig?.showCountry !== false);
  const [footerText, setFooterText] = useState(template.footerConfig?.footerText ?? '');
  const [showPageNumbers, setShowPageNumbers] = useState(template.footerConfig?.showPageNumbers ?? true);
  const [marginTopMm, setMarginTopMm] = useState(template.marginTopMm);
  const [marginRightMm, setMarginRightMm] = useState(template.marginRightMm);
  const [marginBottomMm, setMarginBottomMm] = useState(template.marginBottomMm);
  const [marginLeftMm, setMarginLeftMm] = useState(template.marginLeftMm);
  const [stampPlacement, setStampPlacement] = useState(template.stampPlacement);
  const [signaturePlacement, setSignaturePlacement] = useState(template.signaturePlacement);

  useEffect(() => {
    setLayoutKey(template.layoutKey);
    setShowLogo(template.showLogo);
    setShowLetterhead(template.showLetterhead);
    setShowStamp(template.showStamp);
    setShowSignature(template.showSignature);
    setCustomHeading(template.headerConfig?.customHeading ?? '');
    setSubtitleText(template.headerConfig?.subtitleText ?? '');
    setShowTaxId(template.headerConfig?.showTaxId ?? true);
    setShowContact(template.headerConfig?.showContact ?? true);
    setShowCountry(template.headerConfig?.showCountry !== false);
    setFooterText(template.footerConfig?.footerText ?? '');
    setShowPageNumbers(template.footerConfig?.showPageNumbers ?? true);
    setMarginTopMm(template.marginTopMm);
    setMarginRightMm(template.marginRightMm);
    setMarginBottomMm(template.marginBottomMm);
    setMarginLeftMm(template.marginLeftMm);
    setStampPlacement(template.stampPlacement);
    setSignaturePlacement(template.signaturePlacement);
  }, [template]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clampMargin = (val: number) => Math.min(50, Math.max(5, Number.isFinite(val) ? val : 14));
    await onSave({
      layoutKey,
      showLogo,
      showLetterhead,
      showStamp,
      showSignature,
      headerConfig: {
        customHeading: customHeading.trim(),
        subtitleText: subtitleText.trim(),
        showTaxId,
        showContact,
        showCountry,
      },
      footerConfig: {
        footerText: footerText.trim(),
        showPageNumbers,
      },
      marginTopMm: clampMargin(marginTopMm),
      marginRightMm: clampMargin(marginRightMm),
      marginBottomMm: clampMargin(marginBottomMm),
      marginLeftMm: clampMargin(marginLeftMm),
      stampPlacement,
      signaturePlacement,
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 capitalize">
            {template.documentType} Document Identity &amp; Layout
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Controls applied independently to {template.documentType} print previews and PDFs.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="block space-y-1 sm:col-span-2">
          <span className="font-medium text-slate-700 dark:text-slate-300">Layout Style</span>
          <select
            value={layoutKey}
            onChange={(e) => setLayoutKey(e.target.value as DocumentTemplate['layoutKey'])}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
          >
            <option value="classic_ledger">Classic Ledger (Structured A4 Table)</option>
            <option value="modern_minimal">Modern Minimal (Clean Header Bar)</option>
            <option value="compact_receipt">Compact Receipt (Tight Spacing)</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-medium text-slate-700 dark:text-slate-300">Custom Header Title</span>
          <input
            type="text"
            value={customHeading}
            onChange={(e) => setCustomHeading(e.target.value)}
            placeholder={template.documentType === 'invoice' ? 'INVOICE' : 'QUOTATION'}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
          />
        </label>
        <label className="block space-y-1">
          <span className="font-medium text-slate-700 dark:text-slate-300">Header Subtitle</span>
          <input
            type="text"
            value={subtitleText}
            onChange={(e) => setSubtitleText(e.target.value)}
            placeholder="e.g., Official Tax Invoice / Proposal"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
          />
        </label>
      </div>

      {/* Visibility Toggles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs text-slate-700 dark:text-slate-300 pt-1">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} />
          <span>Show Logo</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showLetterhead} onChange={(e) => setShowLetterhead(e.target.checked)} />
          <span>Show Letterhead</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showStamp} onChange={(e) => setShowStamp(e.target.checked)} />
          <span>Show E-Stamp</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showSignature} onChange={(e) => setShowSignature(e.target.checked)} />
          <span>Show Signature</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showTaxId} onChange={(e) => setShowTaxId(e.target.checked)} />
          <span>Show Tax ID</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showContact} onChange={(e) => setShowContact(e.target.checked)} />
          <span>Show Contact Info</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={showCountry} onChange={(e) => setShowCountry(e.target.checked)} />
          <span>Show Country</span>
        </label>
      </div>

      {/* Stamp & Signature Placement */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="block space-y-1">
          <span className="font-medium text-slate-700 dark:text-slate-300">E-Stamp Placement</span>
          <select
            value={stampPlacement}
            onChange={(e) => setStampPlacement(e.target.value as StampSignaturePlacement)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
          >
            {PLACEMENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-medium text-slate-700 dark:text-slate-300">Signature Placement</span>
          <select
            value={signaturePlacement}
            onChange={(e) => setSignaturePlacement(e.target.value as StampSignaturePlacement)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
          >
            {PLACEMENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Page Margins (mm) */}
      <div className="space-y-1.5 text-xs">
        <div className="font-medium text-slate-700 dark:text-slate-300">Page Margins (mm, 5–50)</div>
        <div className="grid grid-cols-4 gap-2">
          {[
            ['Top', marginTopMm, setMarginTopMm],
            ['Right', marginRightMm, setMarginRightMm],
            ['Bottom', marginBottomMm, setMarginBottomMm],
            ['Left', marginLeftMm, setMarginLeftMm],
          ].map(([label, val, setter]) => (
            <label key={label as string} className="block space-y-0.5">
              <span className="text-[11px] text-slate-500">{label as string}</span>
              <input
                type="number"
                min={5}
                max={50}
                value={val as number}
                onChange={(e) => (setter as React.Dispatch<React.SetStateAction<number>>)(Number(e.target.value))}
                className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs tabular-nums-mono"
              />
            </label>
          ))}
        </div>
      </div>

      {/* Footer Config */}
      <div className="space-y-2 text-xs">
        <label className="block space-y-1">
          <span className="font-medium text-slate-700 dark:text-slate-300">Document Footer Text</span>
          <input
            type="text"
            value={footerText}
            onChange={(e) => setFooterText(e.target.value)}
            placeholder="e.g., Thank you for your business · Bank details / remittance note"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
          />
        </label>
        <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={showPageNumbers}
            onChange={(e) => setShowPageNumbers(e.target.checked)}
          />
          <span>Show page numbers in PDF footer (Page X of Y)</span>
        </label>
      </div>

      <div className="pt-1 flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-medium text-white"
        >
          {saving ? 'Saving...' : `Save ${template.documentType === 'invoice' ? 'Invoice' : 'Quotation'} Identity`}
        </button>
      </div>
    </form>
  );
};

const SequenceRow: React.FC<{
  seq: DocumentSequence;
  saving: boolean;
  onSave: (
    seq: DocumentSequence,
    prefix: string,
    nextNumber: number,
    padding: number,
    resetPolicy: DocumentSequence['resetPolicy'],
  ) => Promise<void>;
}> = ({ seq, saving, onSave }) => {
  const [prefix, setPrefix] = useState(seq.prefix);
  const [nextNum, setNextNum] = useState(seq.nextNumber);
  const [padding, setPadding] = useState(seq.padding);
  const [resetPolicy, setResetPolicy] = useState(seq.resetPolicy);

  return (
    <tr className="h-12">
      <td className="pr-4 font-medium capitalize">{seq.documentType.replace('_', ' ')}</td>
      <td className="pr-4">
        <input
          type="text"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs tabular-nums-mono"
        />
      </td>
      <td className="pr-4">
        <input
          type="number"
          min={1}
          value={nextNum}
          onChange={(e) => setNextNum(Number(e.target.value))}
          className="w-20 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs tabular-nums-mono"
        />
      </td>
      <td className="pr-4">
        <input
          type="number"
          min={1}
          max={10}
          value={padding}
          onChange={(e) => setPadding(Number(e.target.value))}
          className="w-16 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs tabular-nums-mono"
        />
      </td>
      <td className="pr-4">
        <select
          value={resetPolicy}
          onChange={(e) => setResetPolicy(e.target.value as DocumentSequence['resetPolicy'])}
          className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
        >
          <option value="yearly">Yearly</option>
          <option value="monthly">Monthly</option>
          <option value="never">Never</option>
        </select>
      </td>
      <td className="text-right">
        <button
          type="button"
          disabled={saving}
          onClick={() => onSave(seq, prefix, nextNum, padding, resetPolicy)}
          className="rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          Save
        </button>
      </td>
    </tr>
  );
};
