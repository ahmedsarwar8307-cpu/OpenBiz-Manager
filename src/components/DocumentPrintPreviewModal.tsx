import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Printer, Share2, X } from 'lucide-react';
import type { OpenBizRepository } from '../data/repository';
import { formatCurrency } from '../lib/currency';
import { triggerBlobDownload } from '../lib/pdfDownload';
import type {
  BusinessWorkspaceSnapshot,
  Invoice,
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
  onClose: () => void;
  onPdfGenerated?: () => Promise<void>;
}

export const DocumentPrintPreviewModal: React.FC<DocumentPrintPreviewModalProps> = ({
  documentType,
  document,
  party,
  repo,
  snapshot,
  onClose,
  onPdfGenerated,
}) => {
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tmpl = useMemo(
    () =>
      snapshot.templates.find((t) => t.id === document.templateId) ??
      snapshot.templates.find((t) => t.documentType === documentType && t.isDefault),
    [snapshot.templates, document.templateId, documentType],
  );

  const logoAsset = snapshot.assets.find((a) => a.assetType === 'logo' && a.isActive);
  const letterheadAsset = snapshot.assets.find((a) => a.assetType === 'letterhead' && a.isActive);
  const stampAsset = snapshot.assets.find((a) => a.assetType === 'e_stamp' && a.isActive);
  const signatureAsset = snapshot.assets.find((a) => a.assetType === 'signature' && a.isActive);

  const bizSnap = document.businessSnapshot;
  const partySnap = document.partySnapshot;
  const recipientSnap = document.recipientSnapshot;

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
      bizSnap?.countryCode ?? snapshot.business.countryCode,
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
  const showPageNumbers = tmpl?.footerConfig?.showPageNumbers ?? true;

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

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-2 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-4xl max-h-[94vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 shadow-2xl flex flex-col">
        {/* Action Bar (hidden during print) */}
        <div className="no-print px-4 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {documentType === 'invoice' ? 'Invoice' : 'Quotation'} Preview · {docNumber}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Layout: {layoutKey} · Margins: {mTop}/{mRight}/{mBottom}/{mLeft}mm ·{' '}
              {document.lockedAt ? 'Immutable Issued Snapshot' : 'Editable Draft'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloadingPdf}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingPdf ? 'Generating PDF...' : 'Download Server PDF'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Print A4
            </button>
            <button
              type="button"
              onClick={handleWebShare}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </button>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              WhatsApp
            </a>
            <button
              type="button"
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

        {/* Dynamic mm page margin rules matching template settings */}
        <style>{`#print-sheet-root { padding: ${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm; }`}</style>

        {/* A4 Sheet */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div
            id="print-sheet-root"
            className={`mx-auto max-w-[794px] bg-white text-slate-900 border border-slate-200 shadow-sm rounded-lg ${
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
              className={`flex flex-col sm:flex-row sm:items-start justify-between gap-6 pb-5 ${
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

              <div className="text-left sm:text-right space-y-1">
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
              <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800">
                <strong>Cancelled:</strong> {document.cancelReason}
              </div>
            ) : null}

            {/* Bill To + Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs">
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

              <div className="space-y-1.5 sm:text-right">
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
            <div className="overflow-x-auto">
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
            <div className="flex flex-col sm:flex-row justify-between items-start gap-6 pt-2">
              <div className="flex-1 space-y-3 text-xs text-slate-600">
                {document.notes ? (
                  <div>
                    <div className="font-semibold text-slate-800">Notes</div>
                    <p className="mt-0.5 whitespace-pre-line">{document.notes}</p>
                  </div>
                ) : null}
                {document.terms ? (
                  <div>
                    <div className="font-semibold text-slate-800">Terms &amp; Conditions</div>
                    <p className="mt-0.5 whitespace-pre-line">{document.terms}</p>
                  </div>
                ) : null}
                {renderMarksForSlot('totals_left', false)}
              </div>

              <div className="w-full sm:w-80 space-y-2 text-xs">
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

            {/* Footer-Area Stamp & Signature Slots */}
            {((hasStamp && stampPlacement === 'footer_left') ||
              (hasSignature && signaturePlacement === 'footer_left') ||
              (hasStamp && stampPlacement === 'footer_right') ||
              (hasSignature && signaturePlacement === 'footer_right')) ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-3 border-t border-slate-100">
                <div>{renderMarksForSlot('footer_left', false)}</div>
                <div>{renderMarksForSlot('footer_right', true)}</div>
              </div>
            ) : null}

            {/* Document Footer Bar */}
            {footerText || showPageNumbers ? (
              <div className="border-t border-slate-200 pt-3 flex items-center justify-between gap-4 text-[11px] text-slate-500">
                <span>{footerText || ''}</span>
                {showPageNumbers ? <span className="tabular-nums-mono shrink-0">Page 1 of 1</span> : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
