import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Decimal from 'decimal.js';
import { Check, Copy, Download, Printer, Share2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency } from '../lib/currency';
import { triggerBlobDownload } from '../lib/pdfDownload';
import type {
  BusinessWorkspaceSnapshot,
  DerivedPaymentStatus,
  Invoice,
  InvoicePaymentSummaryData,
  Party,
  Quotation,
  SalesDocumentType,
  StampSignaturePlacement,
} from '../types/openbiz';

interface DocumentPrintPreviewModalProps {
  documentType: SalesDocumentType;
  document: Quotation | Invoice;
  party?: Party;
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  autoPrint?: boolean;
  onClose: () => void;
  onPdfGenerated?: () => Promise<void>;
}

const A4_WIDTH_PX = 794;
const A4_MIN_HEIGHT_PX = 1123;

const PAYMENT_STATUS_LABEL: Record<DerivedPaymentStatus, string> = {
  draft: 'Draft',
  unpaid: 'Unpaid',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};

const PAYMENT_STATUS_BADGE: Record<DerivedPaymentStatus, string> = {
  draft: 'border-slate-300 bg-slate-100 text-slate-700',
  unpaid: 'border-blue-200 bg-blue-50 text-blue-800',
  partially_paid: 'border-indigo-200 bg-indigo-50 text-indigo-800',
  paid: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  overdue: 'border-amber-300 bg-amber-50 text-amber-800',
  cancelled: 'border-red-200 bg-red-50 text-red-800',
};

function formatMethodLabel(method: string): string {
  switch (method) {
    case 'bank_transfer':
      return 'Bank Transfer';
    case 'cash':
      return 'Cash';
    case 'card':
      return 'Card';
    case 'cheque':
      return 'Cheque';
    case 'online':
      return 'Online';
    default:
      return 'Other';
  }
}

export const DocumentPrintPreviewModal: React.FC<DocumentPrintPreviewModalProps> = ({
  documentType,
  document,
  party,
  repo,
  snapshot,
  autoPrint = false,
  onClose,
  onPdfGenerated,
}) => {
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomMode, setZoomMode] = useState<'fit' | '100'>('fit');
  const [fitScale, setFitScale] = useState(1);
  const [sheetHeightPx, setSheetHeightPx] = useState(A4_MIN_HEIGHT_PX);
  const [paymentSummary, setPaymentSummary] = useState<InvoicePaymentSummaryData | null>(null);
  const [loadingPaymentSummary, setLoadingPaymentSummary] = useState(
    documentType === 'invoice' && document.status === 'issued',
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const autoPrintedRef = useRef(false);

  const tmpl = useMemo(
    () =>
      snapshot.templates.find((t) => t.id === document.templateId) ??
      snapshot.templates.find((t) => t.documentType === documentType && t.isDefault),
    [snapshot.templates, document.templateId, documentType],
  );

  useEffect(() => {
    let cancelled = false;
    if (documentType !== 'invoice' || document.status !== 'issued') {
      setPaymentSummary(null);
      setLoadingPaymentSummary(false);
      return;
    }
    setLoadingPaymentSummary(true);
    repo
      .getInvoicePaymentSummary(snapshot.business.id, document.id)
      .then((res) => {
        if (!cancelled) setPaymentSummary(res);
      })
      .catch(() => {
        if (!cancelled) setPaymentSummary(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingPaymentSummary(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repo, snapshot.business.id, documentType, document.id, document.status]);

  useEffect(() => {
    const updateMeasurements = () => {
      const container = scrollRef.current;
      if (container) {
        const available = Math.max(240, container.clientWidth - 36);
        setFitScale(Math.min(1, Math.max(0.32, available / A4_WIDTH_PX)));
      }
      const sheet = sheetRef.current;
      if (sheet) {
        setSheetHeightPx(Math.max(A4_MIN_HEIGHT_PX, sheet.offsetHeight));
      }
    };
    updateMeasurements();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateMeasurements) : null;
    if (ro && scrollRef.current) ro.observe(scrollRef.current);
    if (ro && sheetRef.current) ro.observe(sheetRef.current);
    window.addEventListener('resize', updateMeasurements);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateMeasurements);
    };
  }, [paymentSummary, document.items.length, zoomMode]);

  useEffect(() => {
    if (!autoPrint || loadingPaymentSummary || autoPrintedRef.current) return;
    autoPrintedRef.current = true;
    const timer = window.setTimeout(() => {
      window.print();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [autoPrint, loadingPaymentSummary]);

  const logoAsset = snapshot.assets.find((a) => a.assetType === 'logo' && a.isActive);
  const letterheadAsset = snapshot.assets.find((a) => a.assetType === 'letterhead' && a.isActive);
  const stampAsset = snapshot.assets.find((a) => a.assetType === 'e_stamp' && a.isActive);
  const signatureAsset = snapshot.assets.find((a) => a.assetType === 'signature' && a.isActive);

  const bizSnap = document.businessSnapshot;
  const partySnap = document.partySnapshot;
  const recipientSnap = document.recipientSnapshot;

  const showCountry = tmpl?.headerConfig?.showCountry !== false;
  const bizDisplay = {
    name: bizSnap?.name || snapshot.business.name,
    legalName: bizSnap?.legalName ?? snapshot.business.legalName,
    email: bizSnap?.email ?? snapshot.business.email,
    phone: bizSnap?.phone ?? snapshot.business.phone,
    website: bizSnap?.website ?? snapshot.business.website,
    taxNo: bizSnap?.taxRegistrationNo ?? snapshot.business.taxRegistrationNo,
    address: [
      bizSnap?.addressLine1 ?? snapshot.settings.addressLine1,
      bizSnap?.city ?? snapshot.settings.city,
      bizSnap?.postalCode ?? snapshot.settings.postalCode,
      showCountry ? (bizSnap?.countryCode ?? snapshot.business.countryCode) : null,
    ]
      .filter(Boolean)
      .join(', '),
  };

  const partyAddress = party?.addresses.find((a) => a.isDefault) ?? party?.addresses[0];
  const partyDisplay = {
    name: partySnap?.displayName || recipientSnap?.displayName || party?.displayName || 'One-Time Recipient',
    legalName: partySnap?.legalName ?? recipientSnap?.legalName ?? party?.legalName ?? null,
    email: partySnap?.email ?? recipientSnap?.email ?? party?.email ?? null,
    phone: partySnap?.phone ?? recipientSnap?.phone ?? party?.phone ?? null,
    taxId: partySnap?.taxId ?? recipientSnap?.taxId ?? party?.taxId ?? null,
    address:
      partySnap?.billingAddress ??
      recipientSnap?.billingAddress ??
      (partyAddress
        ? [partyAddress.line1, partyAddress.city, partyAddress.postalCode, partyAddress.countryCode]
            .filter(Boolean)
            .join(', ')
        : null),
  };

  const docNumber = document.documentNumber || `DRAFT-${document.id.slice(0, 8).toUpperCase()}`;
  const formattedTotal = formatCurrency(document.grandTotal, document.transactionCurrency, {
    decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
    roundingMode: snapshot.settings.roundingMode,
  });

  const layoutKey = tmpl?.layoutKey ?? 'classic_ledger';
  const showTaxId = tmpl?.headerConfig?.showTaxId ?? true;
  const showContact = tmpl?.headerConfig?.showContact ?? true;
  const customHeading =
    tmpl?.headerConfig?.customHeading?.trim() || (documentType === 'invoice' ? 'INVOICE' : 'QUOTATION');
  const subtitleText = tmpl?.headerConfig?.subtitleText?.trim() || null;
  const footerText = tmpl?.footerConfig?.footerText?.trim() || null;

  const mTop = tmpl?.marginTopMm ?? 14;
  const mRight = tmpl?.marginRightMm ?? 14;
  const mBottom = tmpl?.marginBottomMm ?? 16;
  const mLeft = tmpl?.marginLeftMm ?? 14;
  const stampPlacement: StampSignaturePlacement = tmpl?.stampPlacement ?? 'totals_right';
  const signaturePlacement: StampSignaturePlacement = tmpl?.signaturePlacement ?? 'footer_right';

  const hasStamp = Boolean(tmpl?.showStamp && stampAsset?.previewDataUrl);
  const hasSignature = Boolean(tmpl?.showSignature && signatureAsset?.previewDataUrl);

  const renderMarksForSlot = (slot: StampSignaturePlacement, alignRight: boolean) => {
    const showStampHere = hasStamp && stampPlacement === slot;
    const showSigHere = hasSignature && signaturePlacement === slot;
    if (!showStampHere && !showSigHere) return null;
    return (
      <div className={`flex flex-wrap items-end gap-4 pt-3 ${alignRight ? 'justify-end' : 'justify-start'}`}>
        {showStampHere && stampAsset?.previewDataUrl ? (
          <div className="text-center space-y-1">
            <img
              src={stampAsset.previewDataUrl}
              alt="Authorized e-stamp"
              className="h-16 w-auto max-w-[140px] object-contain mx-auto"
            />
            <div className="text-[10px] text-slate-500">Official Stamp</div>
          </div>
        ) : null}
        {showSigHere && signatureAsset?.previewDataUrl ? (
          <div className="text-center space-y-1">
            <img
              src={signatureAsset.previewDataUrl}
              alt="Authorized signature"
              className="h-12 w-auto max-w-[160px] object-contain mx-auto"
            />
            <div className="border-t border-slate-300 pt-1 text-[10px] text-slate-600 px-3">
              Authorized Signature
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const shareSummary = `${documentType === 'invoice' ? 'Invoice' : 'Quotation'} ${docNumber} from ${bizDisplay.name} — Total: ${formattedTotal} (Issue Date: ${document.issueDate})`;
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(shareSummary)}`;

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setError(null);
    try {
      const { blob, fileName } = await repo.generateAndFetchDocumentPdf(
        snapshot.business.id,
        documentType,
        document.id,
      );
      triggerBlobDownload(blob, fileName);
      if (onPdfGenerated) await onPdfGenerated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate server PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleCopySummary = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(shareSummary);
        setCopiedText(true);
        setTimeout(() => setCopiedText(false), 2000);
      }
    } catch {
      setError('Clipboard access unavailable in this browser context.');
    }
  };

  const handleWebShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${docNumber} — ${bizDisplay.name}`,
          text: shareSummary,
        });
      } catch {
        // User cancelled share sheet
      }
    } else {
      await handleCopySummary();
    }
  };

  const secondaryDateLabel = documentType === 'invoice' ? 'Due Date' : 'Valid Until';
  const secondaryDateValue =
    documentType === 'invoice' ? (document as Invoice).dueDate : (document as Quotation).expiryDate;

  const isCompact = layoutKey === 'compact_receipt';
  const isModern = layoutKey === 'modern_minimal';
  const activeScale = zoomMode === 'fit' ? fitScale : 1;
  const printLabel = documentType === 'invoice' ? 'Print Invoice' : 'Print Quotation';

  const modalContent = (
    <div
      id="print-preview-portal"
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-2 sm:p-4 overflow-hidden"
    >
      <div
        id="print-preview-shell"
        className="w-full max-w-5xl max-h-[95vh] rounded-xl border border-slate-700/60 bg-slate-200 dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Action Bar (hidden during print) */}
        <div className="no-print px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {documentType === 'invoice' ? 'Invoice' : 'Quotation'} Preview · {docNumber}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              A4 Sheet (210mm) · Layout: {layoutKey} · {document.lockedAt ? 'Immutable Issued Snapshot' : 'Editable Draft'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setZoomMode((z) => (z === 'fit' ? '100' : 'fit'))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {zoomMode === 'fit' ? <ZoomIn className="h-3.5 w-3.5" /> : <ZoomOut className="h-3.5 w-3.5" />}
              {zoomMode === 'fit' ? `Fit to Screen (${Math.round(fitScale * 100)}%)` : '100%'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500"
            >
              <Printer className="h-3.5 w-3.5" />
              {printLabel}
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloadingPdf}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingPdf ? 'Generating PDF...' : 'Download Server PDF'}
            </button>
            <button
              type="button"
              onClick={handleWebShare}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </button>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              WhatsApp
            </a>
            <button
              type="button"
              aria-label="Copy document summary"
              onClick={handleCopySummary}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300"
            >
              {copiedText ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              aria-label="Close preview"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error ? (
          <div role="alert" className="no-print mx-4 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}

        <style>{`
          @media screen {
            #print-sheet-root {
              padding: ${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm;
            }
          }
        `}</style>

        {/* Scrollable A4 Canvas Backdrop */}
        <div
          id="print-preview-scroll"
          ref={scrollRef}
          className="flex-1 overflow-auto p-4 sm:p-6 bg-slate-300/75 dark:bg-slate-950/80"
        >
          <div
            id="print-sheet-zoom-wrapper"
            className="mx-auto"
            style={
              activeScale < 1
                ? {
                    width: `${Math.round(A4_WIDTH_PX * activeScale)}px`,
                    height: `${Math.round(sheetHeightPx * activeScale)}px`,
                  }
                : { width: '210mm' }
            }
          >
            <div
              id="print-sheet-root"
              ref={sheetRef}
              style={
                activeScale < 1
                  ? {
                      transform: `scale(${activeScale})`,
                      transformOrigin: 'top left',
                    }
                  : undefined
              }
              className={`w-[210mm] min-h-[297mm] bg-white text-slate-900 border border-slate-200 shadow-xl ${
                isCompact ? 'space-y-4 text-[11px]' : 'space-y-6 text-xs'
              }`}
            >
              {tmpl?.showLetterhead && letterheadAsset?.previewDataUrl ? (
                <img
                  src={letterheadAsset.previewDataUrl}
                  alt="Business letterhead"
                  className="w-full max-h-24 object-contain object-left border-b border-slate-200 pb-4"
                />
              ) : null}

              {/* Header */}
              <div
                className={`flex flex-row items-start justify-between gap-6 pb-5 ${
                  isModern ? 'border-b-2 border-blue-600' : 'border-b border-slate-200'
                }`}
              >
                <div className="flex items-start gap-4">
                  {tmpl?.showLogo && logoAsset?.previewDataUrl ? (
                    <img
                      src={logoAsset.previewDataUrl}
                      alt={bizDisplay.name}
                      className="h-14 w-14 object-contain rounded border border-slate-100"
                    />
                  ) : null}
                  <div className="space-y-0.5 text-xs text-slate-600">
                    <div className="text-base font-bold text-slate-900">{bizDisplay.name}</div>
                    {bizDisplay.legalName && bizDisplay.legalName !== bizDisplay.name ? (
                      <div>{bizDisplay.legalName}</div>
                    ) : null}
                    {bizDisplay.address ? <div>{bizDisplay.address}</div> : null}
                    {showContact ? (
                      <div>{[bizDisplay.email, bizDisplay.phone, bizDisplay.website].filter(Boolean).join(' · ')}</div>
                    ) : null}
                    {showTaxId && bizDisplay.taxNo ? <div>Tax Reg: {bizDisplay.taxNo}</div> : null}
                  </div>
                </div>

                <div className="text-right space-y-1 shrink-0">
                  <div className={`text-xl font-bold tracking-tight ${isModern ? 'text-blue-700' : 'text-slate-900'}`}>
                    {customHeading}
                  </div>
                  {subtitleText ? <div className="text-xs text-slate-500">{subtitleText}</div> : null}
                  <div className="text-xs font-semibold text-slate-700 tabular-nums-mono">{docNumber}</div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    Status: {document.status}
                  </div>
                </div>
              </div>

              {document.status === 'cancelled' && document.cancelReason ? (
                <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800 print-avoid-break">
                  <strong>Cancelled:</strong> {document.cancelReason}
                </div>
              ) : null}

              {/* Bill To + Metadata */}
              <div className="grid grid-cols-2 gap-6 text-xs print-avoid-break">
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    {documentType === 'invoice' ? 'Bill To' : 'Prepared For'}
                    {document.partyId === null ? ' · One-Time Client' : ''}
                  </div>
                  <div className="font-semibold text-slate-900 text-sm">{partyDisplay.name}</div>
                  {partyDisplay.legalName && partyDisplay.legalName !== partyDisplay.name ? (
                    <div className="text-slate-600">{partyDisplay.legalName}</div>
                  ) : null}
                  {partyDisplay.address ? <div className="text-slate-600">{partyDisplay.address}</div> : null}
                  <div className="text-slate-600">
                    {[partyDisplay.email, partyDisplay.phone].filter(Boolean).join(' · ')}
                  </div>
                  {partyDisplay.taxId ? <div className="text-slate-600">Tax ID: {partyDisplay.taxId}</div> : null}
                </div>

                <div className="space-y-1.5 text-right">
                  <div>
                    <span className="text-slate-500">Issue Date: </span>
                    <span className="font-medium tabular-nums-mono">{document.issueDate}</span>
                  </div>
                  {secondaryDateValue ? (
                    <div>
                      <span className="text-slate-500">{secondaryDateLabel}: </span>
                      <span className="font-medium tabular-nums-mono">{secondaryDateValue}</span>
                    </div>
                  ) : null}
                  <div>
                    <span className="text-slate-500">Currency: </span>
                    <span className="font-medium tabular-nums-mono">
                      {document.transactionCurrency}
                      {document.transactionCurrency !== document.baseCurrency
                        ? ` (1 = ${document.exchangeRate} ${document.baseCurrency})`
                        : ''}
                    </span>
                  </div>
                </div>
              </div>

              {/* Items Table */}
              <div>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className={isModern ? 'bg-blue-700 text-white' : 'bg-slate-900 text-white'}>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-left font-medium`}>#</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-left font-medium`}>Description</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-right font-medium`}>Qty</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-right font-medium`}>Unit Price</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-right font-medium`}>Disc.</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-right font-medium`}>Tax</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-3'} text-right font-medium`}>Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {document.items.map((item, idx) => (
                      <tr key={item.id} className={idx % 2 === 1 ? 'bg-slate-50/60' : ''}>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-slate-500 tabular-nums-mono`}>
                          {idx + 1}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'}`}>
                          <div className="font-medium text-slate-900">{item.description}</div>
                          {item.sku ? <div className="text-[10px] text-slate-500">SKU: {item.sku}</div> : null}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-right tabular-nums-mono whitespace-nowrap`}>
                          {item.quantity} {item.unitSymbol ?? ''}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-right tabular-nums-mono whitespace-nowrap`}>
                          {formatCurrency(item.unitPrice, document.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-right tabular-nums-mono whitespace-nowrap`}>
                          {formatCurrency(item.discountAmount, document.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-right tabular-nums-mono`}>
                          {item.taxes && item.taxes.length > 0 ? (
                            <div className="space-y-0.5">
                              {item.taxes.map((t, tIdx) => (
                                <div key={t.id || tIdx} className="text-[10px] leading-tight whitespace-nowrap">
                                  {t.taxCode || t.taxName} {Number(t.ratePercent)}%
                                  {t.isWithholding ? ' (WHT)' : ''}
                                </div>
                              ))}
                            </div>
                          ) : (
                            `${Number(item.taxRatePercent)}%`
                          )}
                        </td>
                        <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2.5 px-3'} text-right font-medium tabular-nums-mono whitespace-nowrap`}>
                          {formatCurrency(item.lineTotal, document.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Notes / Totals + Totals-Area Stamp & Signature Slots */}
              <div className="flex flex-row justify-between items-start gap-6 pt-2 print-avoid-break">
                {(() => {
                  const trimmedNotes = typeof document.notes === 'string' ? document.notes.trim() : '';
                  const trimmedTerms = typeof document.terms === 'string' ? document.terms.trim() : '';
                  const totalsLeftMarks = renderMarksForSlot('totals_left', false);
                  if (!trimmedNotes && !trimmedTerms && !totalsLeftMarks) {
                    return <div className="flex-1" />;
                  }
                  return (
                    <div className="flex-1 space-y-3 text-xs text-slate-600">
                      {trimmedNotes ? (
                        <div>
                          <div className="font-semibold text-slate-800">Notes</div>
                          <p className="mt-0.5 whitespace-pre-line">{trimmedNotes}</p>
                        </div>
                      ) : null}
                      {trimmedTerms ? (
                        <div>
                          <div className="font-semibold text-slate-800">Terms &amp; Conditions</div>
                          <p className="mt-0.5 whitespace-pre-line">{trimmedTerms}</p>
                        </div>
                      ) : null}
                      {totalsLeftMarks}
                    </div>
                  );
                })()}

                <div className="w-80 space-y-2 text-xs shrink-0">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="tabular-nums-mono">
                      {formatCurrency(document.subtotal, document.transactionCurrency, {
                        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                        roundingMode: snapshot.settings.roundingMode,
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Discount Total</span>
                    <span className="tabular-nums-mono">
                      {formatCurrency(document.discountTotal, document.transactionCurrency, {
                        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                        roundingMode: snapshot.settings.roundingMode,
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700 font-medium">
                    <span>Taxable Amount</span>
                    <span className="tabular-nums-mono">
                      {formatCurrency(document.taxableAmount ?? document.subtotal, document.transactionCurrency, {
                        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                        roundingMode: snapshot.settings.roundingMode,
                      })}
                    </span>
                  </div>
                  {document.taxLines.map((tl, i) => (
                    <div key={i} className="flex justify-between text-slate-600">
                      <span>
                        {tl.taxName} ({Number(tl.ratePercent)}%{' '}
                        {tl.isWithholding
                          ? 'WHT'
                          : tl.taxCategory === 'zero_rated'
                            ? 'Zero-Rated'
                            : tl.taxCategory === 'exempt'
                              ? 'Exempt'
                              : tl.taxType}
                        {tl.isCompound ? ', Compound' : ''})
                      </span>
                      <span className={`tabular-nums-mono ${tl.isWithholding ? 'text-amber-700' : ''}`}>
                        {formatCurrency(tl.taxAmount, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ))}
                  {document.additionalTaxTotal !== undefined ? (
                    <div className="flex justify-between text-slate-700 border-t border-slate-200 pt-1.5">
                      <span>Total Additional Taxes</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(document.additionalTaxTotal, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}
                  {document.grossTotal !== undefined ? (
                    <div className="flex justify-between text-slate-800 font-medium">
                      <span>Gross Amount</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(document.grossTotal, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}
                  {Number(document.withholdingTotal || 0) > 0 ? (
                    <div className="flex justify-between text-amber-700 font-medium">
                      <span>Withholding Deductions</span>
                      <span className="tabular-nums-mono">
                        -
                        {formatCurrency(document.withholdingTotal || '0', document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}
                  <div
                    className={`flex justify-between border-t-2 pt-2 text-sm font-bold ${
                      isModern ? 'border-blue-700 text-blue-900' : 'border-slate-900 text-slate-900'
                    }`}
                  >
                    <span>Final Amount Payable</span>
                    <span className="tabular-nums-mono">{formattedTotal}</span>
                  </div>
                  {document.transactionCurrency !== document.baseCurrency ? (
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>Base Total ({document.baseCurrency})</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(document.baseGrandTotal, document.baseCurrency, {
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}

                  {renderMarksForSlot('totals_right', true)}
                </div>
              </div>

              {/* Derived Payment Summary & Receipt History (Issued Invoices Only) */}
              {documentType === 'invoice' && document.status === 'issued' && paymentSummary ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3 print-avoid-break">
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                      Payment Summary
                    </div>
                    <span
                      className={`inline-block rounded border px-2 py-0.5 text-[11px] font-semibold ${
                        PAYMENT_STATUS_BADGE[paymentSummary.paymentStatus]
                      }`}
                    >
                      {PAYMENT_STATUS_LABEL[paymentSummary.paymentStatus]}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-slate-500">Final Amount Payable</div>
                      <div className="font-semibold text-slate-900 tabular-nums-mono mt-0.5">
                        {formatCurrency(paymentSummary.finalPayable, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-slate-500">Amount Received / Paid</div>
                      <div className="font-semibold text-emerald-700 tabular-nums-mono mt-0.5">
                        {formatCurrency(paymentSummary.netAmountPaid, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </div>
                    </div>
                    {new Decimal(paymentSummary.creditApplied || 0).gt(0) ? (
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-slate-500">Credit Notes Applied</div>
                        <div className="font-semibold text-blue-700 tabular-nums-mono mt-0.5">
                          {formatCurrency(paymentSummary.creditApplied, document.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </div>
                      </div>
                    ) : null}
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-slate-500">Outstanding Balance Due</div>
                      <div className="font-bold text-slate-900 tabular-nums-mono mt-0.5">
                        {formatCurrency(paymentSummary.balanceDue, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </div>
                    </div>
                  </div>

                  {paymentSummary.receipts.length > 0 ? (
                    <div className="border-t border-slate-200 pt-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                        Payments Received
                      </div>
                      <table className="w-full text-[11px] border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 text-left">
                            <th className="py-1 pr-2 font-medium">Date</th>
                            <th className="py-1 pr-2 font-medium">Receipt #</th>
                            <th className="py-1 pr-2 font-medium">Method / Reference</th>
                            <th className="py-1 text-right font-medium">Allocated Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70">
                          {paymentSummary.receipts.map((rcpt) => (
                            <tr key={`${rcpt.paymentNumber}-${rcpt.paymentDate}`}>
                              <td className="py-1 pr-2 tabular-nums-mono text-slate-600 whitespace-nowrap">
                                {rcpt.paymentDate}
                              </td>
                              <td className="py-1 pr-2 tabular-nums-mono font-medium text-slate-800 whitespace-nowrap">
                                {rcpt.paymentNumber}
                              </td>
                              <td className="py-1 pr-2 text-slate-600">
                                {formatMethodLabel(rcpt.paymentMethod)}
                                {rcpt.referenceNo ? ` · Ref: ${rcpt.referenceNo}` : ''}
                              </td>
                              <td className="py-1 text-right tabular-nums-mono font-medium text-slate-900 whitespace-nowrap">
                                {formatCurrency(rcpt.allocatedAmount, document.transactionCurrency, {
                                  decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                  roundingMode: snapshot.settings.roundingMode,
                                })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Footer-Area Stamp & Signature Slots */}
              {((hasStamp && stampPlacement === 'footer_left') ||
                (hasSignature && signaturePlacement === 'footer_left') ||
                (hasStamp && stampPlacement === 'footer_right') ||
                (hasSignature && signaturePlacement === 'footer_right')) ? (
                <div className="grid grid-cols-2 gap-6 pt-3 border-t border-slate-100 print-avoid-break">
                  <div>{renderMarksForSlot('footer_left', false)}</div>
                  <div>{renderMarksForSlot('footer_right', true)}</div>
                </div>
              ) : null}

              {/* Document Footer Bar */}
              {footerText ? (
                <div className="border-t border-slate-200 pt-3 text-[11px] text-slate-500">
                  <span>{footerText}</span>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof globalThis.document !== 'undefined') {
    return createPortal(modalContent, globalThis.document.body);
  }
  return modalContent;
};
