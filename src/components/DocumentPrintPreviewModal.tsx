import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Decimal from 'decimal.js';
import { Check, Copy, Download, MessageCircle, Printer, Share2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency } from '../lib/currency';
import {
  buildSharePdfFileName,
  formatPercentClean,
  getRealItemTaxes,
  resolveDiscountPresentation,
  resolvePaymentPresentation,
  resolveTaxPresentation,
  termsContainPaymentDueLanguage,
} from '../lib/documentPresentation';
import { ensurePdfBlob, shareDocumentPdfFile, triggerBlobDownload } from '../lib/pdfDownload';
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
  const [sharingAction, setSharingAction] = useState<'native' | 'whatsapp' | null>(null);
  const [shareNotice, setShareNotice] = useState<{
    tone: 'success' | 'info' | 'warning';
    message: string;
    whatsappUrl?: string;
  } | null>(null);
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
  const cachedPdfRef = useRef<{ key: string; blob: Blob; fileName: string } | null>(null);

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
  const canonicalPdfFileName = buildSharePdfFileName(documentType, docNumber);
  const formattedTotal = formatCurrency(document.grandTotal, document.transactionCurrency, {
    decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
    roundingMode: snapshot.settings.roundingMode,
  });

  const taxPres = useMemo(
    () =>
      resolveTaxPresentation(
        document.items,
        document.taxLines,
        document.taxTotal,
        document.withholdingTotal,
        document.additionalTaxTotal,
      ),
    [document.items, document.taxLines, document.taxTotal, document.withholdingTotal, document.additionalTaxTotal],
  );

  const discPres = useMemo(
    () => resolveDiscountPresentation(document.items, document.discountTotal),
    [document.items, document.discountTotal],
  );

  const payPres = useMemo(
    () =>
      documentType === 'invoice' && document.status === 'issued' && paymentSummary
        ? resolvePaymentPresentation(paymentSummary)
        : null,
    [documentType, document.status, paymentSummary],
  );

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

  const statusTextForShare = payPres ? ` (${payPres.headerStatusLabel})` : '';
  const shareSummary = `${documentType === 'invoice' ? 'Invoice' : 'Quotation'} ${docNumber}${statusTextForShare} from ${bizDisplay.name} — Total: ${formattedTotal} (Issue Date: ${document.issueDate})`;

  const pdfCacheKey = `${documentType}:${document.id}:${document.updatedAt || ''}:${tmpl?.id || ''}:${tmpl?.layoutKey || ''}:${tmpl?.headerConfig?.showCountry !== false ? '1' : '0'}:${paymentSummary?.netAmountPaid || ''}:${paymentSummary?.balanceDue || ''}`;

  const fetchAuthoritativePdf = async (): Promise<{ blob: Blob; fileName: string }> => {
    if (cachedPdfRef.current && cachedPdfRef.current.key === pdfCacheKey) {
      return { blob: cachedPdfRef.current.blob, fileName: cachedPdfRef.current.fileName };
    }
    const { blob } = await repo.generateAndFetchDocumentPdf(
      snapshot.business.id,
      documentType,
      document.id,
    );
    const pdfBlob = ensurePdfBlob(blob);
    cachedPdfRef.current = { key: pdfCacheKey, blob: pdfBlob, fileName: canonicalPdfFileName };
    if (onPdfGenerated) await onPdfGenerated();
    return { blob: pdfBlob, fileName: canonicalPdfFileName };
  };

  const handleDownloadPdf = async () => {
    if (downloadingPdf || sharingAction) return;
    setDownloadingPdf(true);
    setError(null);
    setShareNotice(null);
    try {
      const { blob, fileName } = await fetchAuthoritativePdf();
      triggerBlobDownload(blob, fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate server PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleSharePdf = async (channel: 'native' | 'whatsapp') => {
    if (sharingAction || downloadingPdf) return;
    setSharingAction(channel);
    setError(null);
    setShareNotice(null);
    try {
      const { blob, fileName } = await fetchAuthoritativePdf();
      const outcome = await shareDocumentPdfFile({
        blob,
        fileName,
        title: `${documentType === 'invoice' ? 'Invoice' : 'Quotation'} ${docNumber} — ${bizDisplay.name}`,
        text: shareSummary,
        channel,
        phone: partyDisplay.phone,
      });

      if (outcome.status === 'shared') {
        setShareNotice({
          tone: 'success',
          message: `Shared ${outcome.fileName} successfully.`,
        });
      } else if (outcome.status === 'cancelled') {
        setShareNotice({
          tone: 'info',
          message: 'Sharing was cancelled. No document was sent.',
        });
      } else if (outcome.status === 'downloaded_fallback') {
        setShareNotice({
          tone: 'warning',
          message:
            channel === 'whatsapp'
              ? `PDF downloaded (${outcome.fileName}). Your browser does not support automatic PDF attachments in WhatsApp links — open WhatsApp below and attach the downloaded PDF manually.`
              : `PDF downloaded (${outcome.fileName}). Direct file sharing is not supported in this browser — please attach the downloaded PDF manually.`,
          whatsappUrl: outcome.whatsappUrl,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to prepare or share PDF document.');
    } finally {
      setSharingAction(null);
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

  const secondaryDateLabel = documentType === 'invoice' ? 'Due Date' : 'Valid Until';
  const secondaryDateValue =
    documentType === 'invoice' ? (document as Invoice).dueDate : (document as Quotation).expiryDate;

  const isCompact = layoutKey === 'compact_receipt';
  const isModern = layoutKey === 'modern_minimal';
  const activeScale = zoomMode === 'fit' ? fitScale : 1;
  const printLabel = documentType === 'invoice' ? 'Print Invoice' : 'Print Quotation';
  const headerStatusText = payPres ? payPres.headerStatusLabel : document.status;
  const totalRowLabel =
    documentType === 'invoice' && payPres?.mode !== 'paid'
      ? 'Final Amount Payable'
      : 'Total Amount';
  const trimmedNotes = typeof document.notes === 'string' ? document.notes.trim() : '';
  const trimmedTerms = typeof document.terms === 'string' ? document.terms.trim() : '';
  const showSettledTermsNote = Boolean(
    payPres?.mode === 'paid' && trimmedTerms && termsContainPaymentDueLanguage(trimmedTerms),
  );
  const busyAction = downloadingPdf || sharingAction !== null;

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
              disabled={busyAction}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingPdf ? 'Generating PDF...' : 'Download Server PDF'}
            </button>
            <button
              type="button"
              onClick={() => handleSharePdf('native')}
              disabled={busyAction}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <Share2 className="h-3.5 w-3.5" />
              {sharingAction === 'native' ? 'Preparing PDF...' : 'Share'}
            </button>
            <button
              type="button"
              onClick={() => handleSharePdf('whatsapp')}
              disabled={busyAction}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              {sharingAction === 'whatsapp' ? 'Preparing PDF...' : 'WhatsApp'}
            </button>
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

        {shareNotice ? (
          <div
            role="status"
            className={`no-print mx-4 mt-3 rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              shareNotice.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : shareNotice.tone === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
            }`}
          >
            <span>{shareNotice.message}</span>
            {shareNotice.whatsappUrl ? (
              <a
                href={shareNotice.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50"
              >
                <MessageCircle className="h-3 w-3" />
                Open WhatsApp
              </a>
            ) : null}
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
                isCompact ? 'space-y-4 text-[11px]' : 'space-y-5 text-xs'
              }`}
            >
              {tmpl?.showLetterhead && letterheadAsset?.previewDataUrl ? (
                <img
                  src={letterheadAsset.previewDataUrl}
                  alt="Business letterhead"
                  className="w-full max-h-24 object-contain object-left border-b border-slate-200 pb-3"
                />
              ) : null}

              {/* Header */}
              <div
                className={`flex flex-row items-start justify-between gap-6 pb-4 ${
                  isModern ? 'border-b-2 border-blue-700' : 'border-b border-slate-200'
                }`}
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  {tmpl?.showLogo && logoAsset?.previewDataUrl ? (
                    <img
                      src={logoAsset.previewDataUrl}
                      alt={bizDisplay.name}
                      className="h-12 w-12 object-contain rounded border border-slate-100 shrink-0"
                    />
                  ) : null}
                  <div className="space-y-0.5 text-xs text-slate-600 min-w-0">
                    <div className="text-base font-bold text-slate-900">{bizDisplay.name}</div>
                    {bizDisplay.legalName && bizDisplay.legalName !== bizDisplay.name ? (
                      <div>{bizDisplay.legalName}</div>
                    ) : null}
                    {bizDisplay.address ? <div>{bizDisplay.address}</div> : null}
                    {showContact && (bizDisplay.email || bizDisplay.phone || bizDisplay.website) ? (
                      <div>{[bizDisplay.email, bizDisplay.phone, bizDisplay.website].filter(Boolean).join(' · ')}</div>
                    ) : null}
                    {showTaxId && bizDisplay.taxNo ? <div>Tax Reg: {bizDisplay.taxNo}</div> : null}
                  </div>
                </div>

                <div className="text-right space-y-1 shrink-0">
                  <div
                    className={`text-xl font-bold tracking-tight ${
                      isModern ? 'text-blue-700' : isCompact ? 'text-teal-700' : 'text-slate-900'
                    }`}
                  >
                    {customHeading}
                  </div>
                  {subtitleText ? <div className="text-[11px] text-slate-500">{subtitleText}</div> : null}
                  <div className="text-xs font-semibold text-slate-900 tabular-nums-mono">{docNumber}</div>
                  <div>
                    <span
                      className={`inline-block rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                        payPres?.mode === 'paid'
                          ? PAYMENT_STATUS_BADGE.paid
                          : payPres?.headerStatusLabel === 'Overdue'
                            ? PAYMENT_STATUS_BADGE.overdue
                            : document.status === 'cancelled'
                              ? PAYMENT_STATUS_BADGE.cancelled
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {headerStatusText}
                    </span>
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
                <div className="space-y-0.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {documentType === 'invoice' ? 'Bill To' : 'Prepared For'}
                    {document.partyId === null ? ' · One-Time Client' : ''}
                  </div>
                  <div className="font-semibold text-slate-900 text-sm">{partyDisplay.name}</div>
                  {partyDisplay.legalName && partyDisplay.legalName !== partyDisplay.name ? (
                    <div className="text-slate-600">{partyDisplay.legalName}</div>
                  ) : null}
                  {partyDisplay.address ? <div className="text-slate-600">{partyDisplay.address}</div> : null}
                  {partyDisplay.email || partyDisplay.phone ? (
                    <div className="text-slate-600">
                      {[partyDisplay.email, partyDisplay.phone].filter(Boolean).join(' · ')}
                    </div>
                  ) : null}
                  {partyDisplay.taxId ? <div className="text-slate-600">Tax ID: {partyDisplay.taxId}</div> : null}
                </div>

                <div className="space-y-1 text-right">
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

              {/* Items Table (conditional Discount & Tax columns) */}
              <div>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr
                      className={
                        isModern
                          ? 'bg-blue-700 text-white'
                          : isCompact
                            ? 'bg-teal-700 text-white'
                            : 'bg-slate-900 text-white'
                      }
                    >
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-left font-medium w-8`}>#</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-left font-medium`}>Description</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium w-20`}>Qty</th>
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium w-28`}>Unit Price</th>
                      {discPres.showDiscountColumn ? (
                        <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium w-24`}>Discount</th>
                      ) : null}
                      {taxPres.showTaxColumn ? (
                        <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium w-28`}>Tax</th>
                      ) : null}
                      <th className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium w-28`}>Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {document.items.map((item, idx) => {
                      const realTaxes = getRealItemTaxes(item);
                      const hasItemDisc = new Decimal(item.discountAmount || 0).gt(0);
                      return (
                        <tr key={item.id} className={idx % 2 === 1 ? 'bg-slate-50/70' : ''}>
                          <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-slate-500 tabular-nums-mono align-top`}>
                            {idx + 1}
                          </td>
                          <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} align-top`}>
                            <div className="font-medium text-slate-900 whitespace-pre-line">{item.description}</div>
                            {item.sku ? <div className="text-[10px] text-slate-500">SKU: {item.sku}</div> : null}
                          </td>
                          <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right tabular-nums-mono whitespace-nowrap align-top`}>
                            {item.quantity} {item.unitSymbol ?? ''}
                          </td>
                          <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right tabular-nums-mono whitespace-nowrap align-top`}>
                            {formatCurrency(item.unitPrice, document.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </td>
                          {discPres.showDiscountColumn ? (
                            <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right tabular-nums-mono whitespace-nowrap align-top text-slate-600`}>
                              {hasItemDisc ? (
                                <div className="space-y-0.5">
                                  {item.discountType === 'percent' && new Decimal(item.discountValue || 0).gt(0) ? (
                                    <div className="text-[10px] text-slate-500">{formatPercentClean(item.discountValue)}%</div>
                                  ) : null}
                                  <div>
                                    -
                                    {formatCurrency(item.discountAmount, document.transactionCurrency, {
                                      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                      roundingMode: snapshot.settings.roundingMode,
                                    })}
                                  </div>
                                </div>
                              ) : (
                                '—'
                              )}
                            </td>
                          ) : null}
                          {taxPres.showTaxColumn ? (
                            <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right tabular-nums-mono align-top text-slate-600`}>
                              {realTaxes.length > 0 ? (
                                <div className="space-y-0.5">
                                  {realTaxes.map((t, tIdx) => (
                                    <div key={`${t.taxCode || t.taxName}-${tIdx}`} className="text-[10px] leading-tight whitespace-nowrap">
                                      {t.taxCode || t.taxName} {formatPercentClean(t.ratePercent)}%
                                      {t.isWithholding
                                        ? ' (WHT)'
                                        : t.taxCategory === 'zero_rated'
                                          ? ' (ZR)'
                                          : t.taxCategory === 'exempt'
                                            ? ' (Ex.)'
                                            : ''}
                                    </div>
                                  ))}
                                </div>
                              ) : new Decimal(item.taxRatePercent || 0).gt(0) ? (
                                `${formatPercentClean(item.taxRatePercent)}%`
                              ) : (
                                '—'
                              )}
                            </td>
                          ) : null}
                          <td className={`${isCompact ? 'py-1.5 px-2' : 'py-2 px-2.5'} text-right font-medium tabular-nums-mono whitespace-nowrap align-top`}>
                            {formatCurrency(item.lineTotal, document.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Totals + Totals-Area Stamp & Signature Slots */}
              <div className="flex flex-row justify-between items-start gap-6 pt-1 print-avoid-break">
                <div className="flex-1 space-y-2.5 text-xs text-slate-600">
                  {renderMarksForSlot('totals_left', false)}
                </div>

                <div className="w-80 space-y-1.5 text-xs shrink-0">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="tabular-nums-mono">
                      {formatCurrency(document.subtotal, document.transactionCurrency, {
                        decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                        roundingMode: snapshot.settings.roundingMode,
                      })}
                    </span>
                  </div>

                  {discPres.hasDiscount && new Decimal(document.discountTotal || 0).gt(0) ? (
                    <div className="flex justify-between text-slate-600">
                      <span>{discPres.summaryDiscountLabel}</span>
                      <span className="tabular-nums-mono">
                        -
                        {formatCurrency(document.discountTotal, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}

                  {taxPres.showTaxableAmount ? (
                    <div className="flex justify-between text-slate-700 font-medium">
                      <span>Taxable Amount</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(document.taxableAmount ?? document.subtotal, document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}

                  {taxPres.visibleTaxLines.map((tl, i) => {
                    const isWht = Boolean(tl.isWithholding || tl.taxType === 'withholding');
                    return (
                      <div key={i} className="flex justify-between text-slate-600">
                        <span>
                          {tl.taxName} ({formatPercentClean(tl.ratePercent)}%{' '}
                          {isWht
                            ? 'WHT'
                            : tl.taxCategory === 'zero_rated'
                              ? 'Zero-Rated'
                              : tl.taxCategory === 'exempt'
                                ? 'Exempt'
                                : tl.taxType === 'inclusive'
                                  ? 'Incl.'
                                  : tl.taxType}
                          {tl.isCompound ? ', Compound' : ''})
                        </span>
                        <span className={`tabular-nums-mono ${isWht ? 'text-amber-700' : ''}`}>
                          {isWht ? '-' : ''}
                          {formatCurrency(
                            isWht ? new Decimal(tl.taxAmount || 0).abs().toString() : tl.taxAmount,
                            document.transactionCurrency,
                            {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            },
                          )}
                        </span>
                      </div>
                    );
                  })}

                  {taxPres.showAdditionalTaxTotal ? (
                    <div className="flex justify-between text-slate-700 border-t border-slate-200 pt-1">
                      <span>Total Additional Taxes</span>
                      <span className="tabular-nums-mono">
                        {formatCurrency(taxPres.computedAdditionalTax.toString(), document.transactionCurrency, {
                          decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                          roundingMode: snapshot.settings.roundingMode,
                        })}
                      </span>
                    </div>
                  ) : null}

                  {taxPres.hasWithholdingSection ? (
                    <>
                      <div className="flex justify-between text-slate-800 font-medium">
                        <span>Gross Amount</span>
                        <span className="tabular-nums-mono">
                          {formatCurrency(
                            document.grossTotal ??
                              new Decimal(document.grandTotal || 0).plus(taxPres.computedWithholding).toString(),
                            document.transactionCurrency,
                            {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            },
                          )}
                        </span>
                      </div>
                      <div className="flex justify-between text-amber-700 font-medium">
                        <span>Withholding Deductions</span>
                        <span className="tabular-nums-mono">
                          -
                          {formatCurrency(taxPres.computedWithholding.toString(), document.transactionCurrency, {
                            decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                            roundingMode: snapshot.settings.roundingMode,
                          })}
                        </span>
                      </div>
                    </>
                  ) : null}

                  <div
                    className={`flex justify-between border-t-2 pt-2 text-sm font-bold ${
                      isModern
                        ? 'border-blue-700 text-blue-900'
                        : isCompact
                          ? 'border-teal-700 text-teal-900'
                          : 'border-slate-900 text-slate-900'
                    }`}
                  >
                    <span>{totalRowLabel}</span>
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

              {/* Scenario-aware Payment Summary & Receipt History (Issued Invoices ONLY — never on Quotations) */}
              {documentType === 'invoice' && document.status === 'issued' && paymentSummary && payPres ? (
                <div
                  className={`rounded-lg border p-3.5 space-y-2.5 print-avoid-break ${
                    payPres.mode === 'paid'
                      ? 'border-emerald-200 bg-emerald-50/70'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div
                      className={`text-[11px] font-bold uppercase tracking-wider ${
                        payPres.mode === 'paid' ? 'text-emerald-800' : 'text-slate-700'
                      }`}
                    >
                      {payPres.mode === 'paid' ? 'Payment Status: Paid' : 'Payment Summary'}
                    </div>
                    {payPres.mode === 'paid' ? (
                      <span className="text-xs font-medium text-emerald-800">
                        Paid in full — no balance due.
                      </span>
                    ) : (
                      <span
                        className={`inline-block rounded border px-2 py-0.5 text-[11px] font-semibold ${
                          PAYMENT_STATUS_BADGE[paymentSummary.paymentStatus]
                        }`}
                      >
                        {payPres.statusLabel}
                      </span>
                    )}
                  </div>

                  {payPres.showPaidToDateRow || payPres.showCreditAppliedRow || payPres.showBalanceDueRow ? (
                    <div className="flex flex-wrap gap-x-8 gap-y-2 text-xs">
                      {payPres.showPaidToDateRow ? (
                        <div>
                          <div className="text-[10px] uppercase tracking-wide text-slate-500">
                            Amount Received / Paid to Date
                          </div>
                          <div className="font-semibold text-emerald-700 tabular-nums-mono mt-0.5">
                            {formatCurrency(paymentSummary.netAmountPaid, document.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        </div>
                      ) : null}
                      {payPres.showCreditAppliedRow ? (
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
                      {payPres.showBalanceDueRow ? (
                        <div>
                          <div className="text-[10px] uppercase tracking-wide text-slate-500">Outstanding Balance Due</div>
                          <div className="font-bold text-slate-900 tabular-nums-mono mt-0.5">
                            {formatCurrency(paymentSummary.balanceDue, document.transactionCurrency, {
                              decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                              roundingMode: snapshot.settings.roundingMode,
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {payPres.showReceiptsTable ? (
                    <div className="border-t border-slate-200/80 pt-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                        Payments Received
                      </div>
                      <table className="w-full text-[11px] border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500 text-left">
                            <th className="py-1 pr-2 font-medium">Date</th>
                            <th className="py-1 pr-2 font-medium">Receipt #</th>
                            <th className="py-1 pr-2 font-medium">Method / Reference</th>
                            <th className="py-1 text-right font-medium">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70">
                          {paymentSummary.receipts.map((rcpt) => {
                            const hasRefund = new Decimal(rcpt.refundedAmount || 0).gt(0);
                            return (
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
                                  {formatCurrency(
                                    hasRefund ? rcpt.netAllocatedAmount : rcpt.allocatedAmount,
                                    document.transactionCurrency,
                                    {
                                      decimalPlacesOverride: snapshot.settings.decimalPlacesOverride,
                                      roundingMode: snapshot.settings.roundingMode,
                                    },
                                  )}
                                  {hasRefund ? ' (net)' : ''}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Notes & Verbatim Contractual Terms */}
              {trimmedNotes || trimmedTerms ? (
                <div className="space-y-3 text-xs text-slate-600 pt-1 print-avoid-break">
                  {trimmedNotes ? (
                    <div>
                      <div className="font-semibold text-slate-800">Notes</div>
                      <p className="mt-0.5 whitespace-pre-line">{trimmedNotes}</p>
                    </div>
                  ) : null}
                  {trimmedTerms ? (
                    <div>
                      <div className="font-semibold text-slate-800">Terms &amp; Conditions</div>
                      {showSettledTermsNote ? (
                        <p className="mt-0.5 text-[11px] italic text-emerald-700">
                          Original contractual terms preserved below. This invoice has been paid in full.
                        </p>
                      ) : null}
                      <p className="mt-0.5 whitespace-pre-line">{trimmedTerms}</p>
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
