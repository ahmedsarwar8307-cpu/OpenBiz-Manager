import PDFDocument from 'pdfkit';
import Decimal from 'decimal.js';

export type StampSignaturePlacement = 'totals_left' | 'totals_right' | 'footer_left' | 'footer_right';

export interface PdfRenderPayload {
  documentType: 'quotation' | 'invoice';
  documentNumber: string;
  statusLabel: string;
  issueDate: string;
  secondaryDateLabel: string;
  secondaryDate: string | null;
  transactionCurrency: string;
  baseCurrency: string;
  exchangeRate: string;
  decimalPlaces: number;
  roundingMode: 'half_up' | 'half_even' | 'half_down';
  subtotal: string;
  discountTotal: string;
  taxableAmount?: string;
  additionalTaxTotal?: string;
  grossTotal?: string;
  withholdingTotal?: string;
  taxTotal: string;
  grandTotal: string;
  baseGrandTotal: string;
  notes: string | null;
  terms: string | null;
  template: {
    layoutKey: 'classic_ledger' | 'modern_minimal' | 'compact_receipt';
    showLogo: boolean;
    showLetterhead: boolean;
    showStamp: boolean;
    showSignature?: boolean;
    headerConfig?: {
      customHeading?: string;
      subtitleText?: string;
      showTaxId?: boolean;
      showContact?: boolean;
      showCountry?: boolean;
    };
    footerConfig?: {
      footerText?: string;
      showPageNumbers?: boolean;
    };
    marginTopMm?: number;
    marginRightMm?: number;
    marginBottomMm?: number;
    marginLeftMm?: number;
    stampPlacement?: StampSignaturePlacement;
    signaturePlacement?: StampSignaturePlacement;
  };
  business: {
    name: string;
    legalName: string | null;
    email: string | null;
    phone: string | null;
    website: string | null;
    taxRegistrationNo: string | null;
    addressLine1: string | null;
    city: string | null;
    postalCode: string | null;
    countryCode: string;
  };
  party: {
    displayName: string;
    legalName: string | null;
    email: string | null;
    phone: string | null;
    taxId: string | null;
    billingAddress: string | null;
    isOneTimeRecipient?: boolean;
  };
  items: Array<{
    description: string;
    sku: string | null;
    quantity: string;
    unitSymbol: string | null;
    unitPrice: string;
    discountAmount: string;
    taxRateName?: string | null;
    taxRatePercent: string;
    taxes?: Array<{
      taxName: string;
      taxCategory?: string;
      taxType: string;
      ratePercent: string;
      isWithholding?: boolean;
      taxAmount: string;
    }>;
    lineSubtotal: string;
    lineTaxAmount: string;
    lineTotal: string;
  }>;
  taxLines: Array<{
    taxName: string;
    taxCategory?: string;
    taxType: string;
    ratePercent: string;
    isCompound?: boolean;
    isWithholding?: boolean;
    taxableAmount: string;
    taxAmount: string;
  }>;
  assets?: {
    logoDataUrl?: string | null;
    letterheadDataUrl?: string | null;
    stampDataUrl?: string | null;
    signatureDataUrl?: string | null;
  };
  paymentSummary?: {
    finalPayable: string;
    netAmountPaid: string;
    creditApplied: string;
    balanceDue: string;
    paymentStatus: string;
    receipts: Array<{
      paymentNumber: string;
      paymentDate: string;
      paymentMethod: string;
      referenceNo?: string | null;
      allocatedAmount: string;
      refundedAmount?: string;
      netAllocatedAmount: string;
    }>;
  };
}

function formatPaymentStatusLabel(status: string): string {
  switch (status) {
    case 'partially_paid':
      return 'Partially Paid';
    case 'paid':
      return 'Paid';
    case 'overdue':
      return 'Overdue';
    case 'unpaid':
      return 'Unpaid';
    case 'cancelled':
      return 'Cancelled';
    case 'draft':
      return 'Draft';
    default:
      return status.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
  }
}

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

function decodeSupportedImageDataUrl(dataUrl?: string | null): Buffer | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length < 8) return null;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!isPng && !isJpg) return null;
  return buf;
}

function mmToPt(mm: number | undefined, fallbackMm = 15): number {
  const numeric = typeof mm === 'number' && Number.isFinite(mm) ? mm : fallbackMm;
  const clamped = Math.min(50, Math.max(5, numeric));
  return Math.round((clamped * 72) / 25.4);
}

function formatMoney(amount: string, currency: string, decimals: number): string {
  const dec = new Decimal(amount || 0);
  const abs = dec.abs().toFixed(decimals);
  const [intPart, fracPart] = abs.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const num = fracPart !== undefined ? `${withCommas}.${fracPart}` : withCommas;
  return `${dec.isNegative() ? '-' : ''}${currency} ${num}`;
}

export async function renderSalesDocumentPdf(payload: PdfRenderPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const marginTop = mmToPt(payload.template?.marginTopMm, 15);
    const marginRight = mmToPt(payload.template?.marginRightMm, 15);
    const marginBottom = mmToPt(payload.template?.marginBottomMm, 15);
    const marginLeft = mmToPt(payload.template?.marginLeftMm, 15);

    const doc = new PDFDocument({
      size: 'A4',
      bufferPages: true,
      margins: {
        top: marginTop,
        right: marginRight,
        bottom: Math.max(marginBottom, 34),
        left: marginLeft,
      },
      info: {
        Title: `${payload.documentType.toUpperCase()} ${payload.documentNumber}`,
        Author: payload.business.name,
        Creator: 'OpenBiz Manager',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;
    const rightX = leftX + pageWidth;
    const isCompact = payload.template.layoutKey === 'compact_receipt';
    const accent =
      payload.template.layoutKey === 'modern_minimal'
        ? '#2563EB'
        : isCompact
          ? '#0F766E'
          : '#0F172A';
    const muted = '#475569';
    const border = '#CBD5E1';

    const headerCfg = payload.template.headerConfig ?? {};
    const footerCfg = payload.template.footerConfig ?? {};
    const showTaxId = headerCfg.showTaxId !== false;
    const showContact = headerCfg.showContact !== false;
    const showCountry = headerCfg.showCountry !== false;

    let y = doc.page.margins.top;

    // Optional Letterhead banner image
    const letterheadBuf = payload.template.showLetterhead
      ? decodeSupportedImageDataUrl(payload.assets?.letterheadDataUrl)
      : null;
    if (letterheadBuf) {
      try {
        doc.image(letterheadBuf, leftX, y, { fit: [pageWidth, 68] });
        y += 76;
      } catch {
        // Ignore invalid image buffer gracefully
      }
    }

    // Header: Business identity + Document title/number
    const logoBuf = payload.template.showLogo
      ? decodeSupportedImageDataUrl(payload.assets?.logoDataUrl)
      : null;
    let textStartX = leftX;
    if (logoBuf) {
      try {
        doc.image(logoBuf, leftX, y, { fit: [52, 52] });
        textStartX = leftX + 62;
      } catch {
        // Ignore invalid image buffer gracefully
      }
    }

    const bizBlockWidth = Math.max(150, pageWidth - 200 - (textStartX - leftX));
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(isCompact ? 13 : 15).text(payload.business.name, textStartX, y, {
      width: bizBlockWidth,
    });
    let bizY = doc.y + 2;
    doc.font('Helvetica').fontSize(isCompact ? 8 : 8.5).fillColor(muted);
    const bizLines = [
      payload.business.legalName,
      [
        payload.business.addressLine1,
        payload.business.city,
        payload.business.postalCode,
        showCountry ? payload.business.countryCode : null,
      ]
        .filter(Boolean)
        .join(', '),
      showTaxId && payload.business.taxRegistrationNo ? `Tax Reg: ${payload.business.taxRegistrationNo}` : null,
      showContact ? [payload.business.email, payload.business.phone, payload.business.website].filter(Boolean).join(' · ') : null,
    ].filter(Boolean) as string[];
    for (const line of bizLines) {
      doc.text(line, textStartX, bizY, { width: bizBlockWidth });
      bizY = doc.y + 1;
    }

    // Right side document badge/header
    const defaultHeading = payload.documentType === 'invoice' ? 'INVOICE' : 'QUOTATION';
    const docHeading = headerCfg.customHeading?.trim() ? headerCfg.customHeading.trim() : defaultHeading;
    doc.fillColor(accent).font('Helvetica-Bold').fontSize(isCompact ? 15 : 18).text(docHeading, rightX - 190, y, {
      width: 190,
      align: 'right',
    });
    if (headerCfg.subtitleText?.trim()) {
      doc.fillColor(muted).font('Helvetica').fontSize(8).text(headerCfg.subtitleText.trim(), rightX - 190, doc.y + 1, {
        width: 190,
        align: 'right',
      });
    }
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(payload.documentNumber, rightX - 190, doc.y + 2, {
      width: 190,
      align: 'right',
    });
    doc.font('Helvetica').fontSize(8.5).fillColor(muted);
    doc.text(`Status: ${payload.statusLabel.toUpperCase()}`, rightX - 190, doc.y + 3, { width: 190, align: 'right' });
    doc.text(`Issue Date: ${payload.issueDate}`, rightX - 190, doc.y + 2, { width: 190, align: 'right' });
    if (payload.secondaryDate) {
      doc.text(`${payload.secondaryDateLabel}: ${payload.secondaryDate}`, rightX - 190, doc.y + 2, {
        width: 190,
        align: 'right',
      });
    }

    y = Math.max(bizY, doc.y) + (isCompact ? 10 : 16);
    doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor(border).lineWidth(0.75).stroke();
    y += isCompact ? 10 : 14;

    // Bill To / Prepared For section
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text(
      payload.documentType === 'invoice' ? 'BILL TO' : 'PREPARED FOR',
      leftX,
      y,
    );
    doc.font('Helvetica-Bold').fontSize(10.5).text(payload.party.displayName, leftX, doc.y + 3, { width: Math.max(180, pageWidth - 205) });
    doc.font('Helvetica').fontSize(8.5).fillColor(muted);
    const partyLines = [
      payload.party.legalName,
      payload.party.billingAddress,
      payload.party.taxId ? `Tax ID: ${payload.party.taxId}` : null,
      [payload.party.email, payload.party.phone].filter(Boolean).join(' · '),
    ].filter(Boolean) as string[];
    for (const line of partyLines) {
      doc.text(line, leftX, doc.y + 1, { width: Math.max(180, pageWidth - 205) });
    }

    // Currency & Exchange Info on right
    doc.font('Helvetica').fontSize(8.5).fillColor(muted);
    doc.text(`Currency: ${payload.transactionCurrency}`, rightX - 190, y, { width: 190, align: 'right' });
    if (payload.transactionCurrency !== payload.baseCurrency) {
      doc.text(`Exchange Rate: 1 ${payload.transactionCurrency} = ${payload.exchangeRate} ${payload.baseCurrency}`, rightX - 190, doc.y + 2, {
        width: 190,
        align: 'right',
      });
    }

    y = Math.max(doc.y, y + 44) + (isCompact ? 12 : 18);

    // Line items table header
    const colDescW = pageWidth - 280;
    const colQtyX = leftX + colDescW;
    const colPriceX = colQtyX + 48;
    const colTaxX = colPriceX + 68;
    const colTotalX = colTaxX + 80;

    const drawTableHeader = (topY: number) => {
      doc.rect(leftX, topY, pageWidth, 22).fill(accent);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      doc.text('Description', leftX + 6, topY + 7, { width: colDescW - 10 });
      doc.text('Qty', colQtyX, topY + 7, { width: 44, align: 'right' });
      doc.text('Unit Price', colPriceX, topY + 7, { width: 64, align: 'right' });
      doc.text('Tax', colTaxX, topY + 7, { width: 76, align: 'right' });
      doc.text('Total', colTotalX, topY + 7, { width: 80, align: 'right' });
      return topY + 26;
    };

    y = drawTableHeader(y);

    const fmtPct = (raw: string) => new Decimal(raw || 0).toFixed(2).replace(/\.?0+$/, '') || '0';

    for (const item of payload.items) {
      const descText = item.sku ? `${item.description}\nSKU: ${item.sku}` : item.description;
      const taxCellText =
        item.taxes && item.taxes.length > 0
          ? item.taxes
              .map((t) => {
                const sign = t.isWithholding || t.taxType === 'withholding' ? '-' : '';
                return `${sign}${fmtPct(t.ratePercent)}% ${t.taxName}`;
              })
              .join('\n')
          : `${fmtPct(item.taxRatePercent)}%${item.taxRateName ? ` ${item.taxRateName}` : ''}`;

      doc.font('Helvetica').fontSize(isCompact ? 8 : 8.5);
      const descHeight = doc.heightOfString(descText, { width: colDescW - 10 });
      doc.font('Helvetica').fontSize(7.5);
      const taxHeight = doc.heightOfString(taxCellText, { width: 76 });
      const rowHeight = Math.max(isCompact ? 18 : 22, descHeight + 10, taxHeight + 10);

      if (y + rowHeight > doc.page.height - doc.page.margins.bottom - 90) {
        doc.addPage();
        y = drawTableHeader(doc.page.margins.top);
      }

      doc.fillColor('#0F172A').font('Helvetica').fontSize(isCompact ? 8 : 8.5);
      doc.text(item.description, leftX + 6, y + 3, { width: colDescW - 10 });
      if (item.sku) {
        doc.fillColor(muted).fontSize(7.5).text(`SKU: ${item.sku}`, leftX + 6, doc.y + 1, { width: colDescW - 10 });
      }
      doc.fillColor('#0F172A').fontSize(isCompact ? 8 : 8.5);
      const qtyStr = `${new Decimal(item.quantity).toString()}${item.unitSymbol ? ` ${item.unitSymbol}` : ''}`;
      doc.text(qtyStr, colQtyX, y + 3, { width: 44, align: 'right' });
      doc.text(formatMoney(item.unitPrice, payload.transactionCurrency, payload.decimalPlaces), colPriceX, y + 3, {
        width: 64,
        align: 'right',
      });
      doc.fillColor(muted).fontSize(7.5).text(taxCellText, colTaxX, y + 3, { width: 76, align: 'right' });
      doc.fillColor('#0F172A').fontSize(isCompact ? 8 : 8.5).font('Helvetica-Bold').text(
        formatMoney(item.lineTotal, payload.transactionCurrency, payload.decimalPlaces),
        colTotalX,
        y + 3,
        { width: 80, align: 'right' },
      );

      y += rowHeight;
      doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
      y += 4;
    }

    const withholdingLines = payload.taxLines.filter((tl) => tl.isWithholding || tl.taxType === 'withholding');
    const positiveLines = payload.taxLines.filter((tl) => !(tl.isWithholding || tl.taxType === 'withholding'));
    const computedWithholding =
      payload.withholdingTotal !== undefined
        ? new Decimal(payload.withholdingTotal || 0)
        : withholdingLines.reduce((acc, tl) => acc.plus(new Decimal(tl.taxAmount || 0).abs()), new Decimal(0));
    const computedAdditionalTax =
      payload.additionalTaxTotal !== undefined
        ? new Decimal(payload.additionalTaxTotal || 0)
        : positiveLines.reduce((acc, tl) => acc.plus(new Decimal(tl.taxAmount || 0)), new Decimal(0));
    const computedGross =
      payload.grossTotal !== undefined
        ? new Decimal(payload.grossTotal || 0)
        : new Decimal(payload.grandTotal || 0).plus(computedWithholding);
    const computedTaxable = new Decimal(payload.taxableAmount ?? payload.subtotal ?? 0);
    const hasWithholdingSection = computedWithholding.gt(0) || withholdingLines.length > 0;

    const estimatedSummaryRows =
      4 +
      (new Decimal(payload.discountTotal || 0).gt(0) ? 1 : 0) +
      Math.max(1, payload.taxLines.length) +
      (hasWithholdingSection ? 2 : 0) +
      (payload.transactionCurrency !== payload.baseCurrency ? 1 : 0);

    y += 12;
    if (y + estimatedSummaryRows * 16 + 32 > doc.page.height - doc.page.margins.bottom - 20) {
      doc.addPage();
      y = doc.page.margins.top;
    }

    const totalsStartY = y;

    // Totals summary block on right
    const summaryX = rightX - 245;
    const drawSummaryRow = (label: string, val: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 8.5).fillColor(bold ? '#0F172A' : muted);
      doc.text(label, summaryX, y, { width: 140, align: 'left' });
      doc.fillColor('#0F172A').text(val, summaryX + 140, y, { width: 105, align: 'right' });
      y += bold ? 18 : Math.max(14, doc.heightOfString(label, { width: 140 }) + 4);
    };

    drawSummaryRow('Subtotal', formatMoney(payload.subtotal, payload.transactionCurrency, payload.decimalPlaces));
    if (new Decimal(payload.discountTotal || 0).gt(0)) {
      drawSummaryRow('Discounts', `-${formatMoney(payload.discountTotal, payload.transactionCurrency, payload.decimalPlaces)}`);
    }
    if (new Decimal(payload.discountTotal || 0).gt(0) || payload.taxableAmount !== undefined || payload.taxLines.length > 0) {
      drawSummaryRow('Taxable Amount', formatMoney(computedTaxable.toString(), payload.transactionCurrency, payload.decimalPlaces));
    }

    for (const tl of payload.taxLines) {
      const isWht = Boolean(tl.isWithholding || tl.taxType === 'withholding');
      const tag = isWht
        ? ' WHT'
        : tl.taxCategory === 'zero_rated'
          ? ' Zero-Rated'
          : tl.taxCategory === 'exempt'
            ? ' Exempt'
            : tl.isCompound
              ? ' Compound'
              : tl.taxType === 'inclusive'
                ? ' Incl.'
                : '';
      const formattedVal = isWht
        ? `-${formatMoney(new Decimal(tl.taxAmount || 0).abs().toString(), payload.transactionCurrency, payload.decimalPlaces)}`
        : formatMoney(tl.taxAmount, payload.transactionCurrency, payload.decimalPlaces);
      drawSummaryRow(`${tl.taxName} (${fmtPct(tl.ratePercent)}%${tag})`, formattedVal);
    }
    if (payload.taxLines.length === 0) {
      drawSummaryRow('Tax', formatMoney(payload.taxTotal, payload.transactionCurrency, payload.decimalPlaces));
    }
    if (computedAdditionalTax.gt(0) || positiveLines.length > 1) {
      drawSummaryRow('Total Additional Taxes', formatMoney(computedAdditionalTax.toString(), payload.transactionCurrency, payload.decimalPlaces));
    }
    if (hasWithholdingSection) {
      drawSummaryRow('Gross Amount', formatMoney(computedGross.toString(), payload.transactionCurrency, payload.decimalPlaces));
      drawSummaryRow('Withholding Deductions', `-${formatMoney(computedWithholding.toString(), payload.transactionCurrency, payload.decimalPlaces)}`);
    }

    doc.moveTo(summaryX, y).lineTo(rightX, y).strokeColor(border).lineWidth(0.75).stroke();
    y += 6;
    drawSummaryRow('Final Amount Payable', formatMoney(payload.grandTotal, payload.transactionCurrency, payload.decimalPlaces), true);

    if (payload.transactionCurrency !== payload.baseCurrency) {
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(
        `Base Equivalent (${payload.baseCurrency}): ${formatMoney(payload.baseGrandTotal, payload.baseCurrency, payload.decimalPlaces)}`,
        summaryX,
        y,
        { width: 245, align: 'right' },
      );
      y += 14;
    }

    const totalsEndY = y;

    // Resolve E-Stamp (supports PNG alpha transparency) & Authorized Signature placements
    const stampBuf = payload.template.showStamp
      ? decodeSupportedImageDataUrl(payload.assets?.stampDataUrl)
      : null;
    const signatureBuf = payload.template.showSignature
      ? decodeSupportedImageDataUrl(payload.assets?.signatureDataUrl)
      : null;

    const stampPlacement: StampSignaturePlacement = payload.template.stampPlacement ?? 'totals_left';
    const signaturePlacement: StampSignaturePlacement = payload.template.signaturePlacement ?? 'totals_right';

    let extraBelowTotalsY = totalsEndY;
    const bothShareTotalsLeft = stampBuf && signatureBuf && stampPlacement === 'totals_left' && signaturePlacement === 'totals_left';
    const bothShareTotalsRight = stampBuf && signatureBuf && stampPlacement === 'totals_right' && signaturePlacement === 'totals_right';

    const drawStampAt = (xPos: number, yPos: number) => {
      if (!stampBuf) return;
      try {
        doc.image(stampBuf, xPos, yPos, { fit: [82, 82] });
      } catch {
        // Ignore invalid image buffer gracefully
      }
    };

    const drawSignatureAt = (xPos: number, yPos: number) => {
      if (!signatureBuf) return;
      try {
        doc.image(signatureBuf, xPos, yPos, { fit: [120, 44] });
        doc.moveTo(xPos, yPos + 46).lineTo(xPos + 124, yPos + 46).strokeColor(border).lineWidth(0.6).stroke();
        doc.font('Helvetica').fontSize(7.5).fillColor(muted).text('Authorized Signature', xPos, yPos + 49, {
          width: 124,
          align: 'center',
          lineBreak: false,
        });
      } catch {
        // Ignore invalid image buffer gracefully
      }
    };

    // Place totals-section stamp / signature
    if (stampBuf && stampPlacement === 'totals_left') {
      drawStampAt(leftX, totalsStartY);
      extraBelowTotalsY = Math.max(extraBelowTotalsY, totalsStartY + 84);
    }
    if (signatureBuf && signaturePlacement === 'totals_left') {
      const sigX = bothShareTotalsLeft ? leftX + 94 : leftX;
      drawSignatureAt(sigX, totalsStartY + 6);
      extraBelowTotalsY = Math.max(extraBelowTotalsY, totalsStartY + 64);
    }

    if (stampBuf && stampPlacement === 'totals_right') {
      const stX = bothShareTotalsRight ? rightX - 216 : rightX - 86;
      drawStampAt(stX, totalsEndY + 6);
      extraBelowTotalsY = Math.max(extraBelowTotalsY, totalsEndY + 90);
    }
    if (signatureBuf && signaturePlacement === 'totals_right') {
      drawSignatureAt(rightX - 126, totalsEndY + 8);
      extraBelowTotalsY = Math.max(extraBelowTotalsY, totalsEndY + 70);
    }

    // Derived Payment Summary & Receipt History (for issued invoices; kept separate from locked invoice totals)
    y = Math.max(extraBelowTotalsY + 14, doc.y + 14);
    if (payload.documentType === 'invoice' && payload.paymentSummary) {
      const ps = payload.paymentSummary;
      if (y > doc.page.height - doc.page.margins.bottom - 105) {
        doc.addPage();
        y = doc.page.margins.top;
      }

      const boxHeight = new Decimal(ps.creditApplied || 0).gt(0) ? 74 : 60;
      doc.rect(leftX, y, pageWidth, boxHeight).fillAndStroke('#F8FAFC', border);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A').text('PAYMENT SUMMARY', leftX + 10, y + 8);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(accent).text(
        `Status: ${formatPaymentStatusLabel(ps.paymentStatus)}`,
        rightX - 150,
        y + 8,
        { width: 140, align: 'right' },
      );

      let psY = y + 23;
      const drawPsRow = (label: string, val: string, bold = false) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(bold ? '#0F172A' : muted).text(label, leftX + 10, psY, {
          width: 240,
        });
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor('#0F172A').text(val, rightX - 190, psY, {
          width: 180,
          align: 'right',
        });
        psY += 13;
      };

      drawPsRow('Amount Received / Paid to Date', formatMoney(ps.netAmountPaid, payload.transactionCurrency, payload.decimalPlaces));
      if (new Decimal(ps.creditApplied || 0).gt(0)) {
        drawPsRow('Credit Notes Applied', formatMoney(ps.creditApplied, payload.transactionCurrency, payload.decimalPlaces));
      }
      drawPsRow('Outstanding Balance Due', formatMoney(ps.balanceDue, payload.transactionCurrency, payload.decimalPlaces), true);
      y += boxHeight + 10;

      if (ps.receipts.length > 0) {
        if (y > doc.page.height - doc.page.margins.bottom - 70) {
          doc.addPage();
          y = doc.page.margins.top;
        }
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#0F172A').text('PAYMENTS RECEIVED', leftX, y);
        y += 12;
        doc.rect(leftX, y, pageWidth, 16).fill(accent);
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#FFFFFF');
        doc.text('Date', leftX + 6, y + 4.5, { width: 72 });
        doc.text('Receipt #', leftX + 82, y + 4.5, { width: 110 });
        doc.text('Method / Reference', leftX + 196, y + 4.5, { width: pageWidth - 310 });
        doc.text('Allocated Amount', rightX - 108, y + 4.5, { width: 102, align: 'right' });
        y += 18;

        for (const rcpt of ps.receipts) {
          if (y > doc.page.height - doc.page.margins.bottom - 35) {
            doc.addPage();
            y = doc.page.margins.top;
          }
          const methodAndRef = rcpt.referenceNo
            ? `${formatMethodLabel(rcpt.paymentMethod)} · Ref: ${rcpt.referenceNo}`
            : formatMethodLabel(rcpt.paymentMethod);
          const hasRefund = new Decimal(rcpt.refundedAmount || 0).gt(0);
          const amountDisplay = hasRefund
            ? `${formatMoney(rcpt.netAllocatedAmount, payload.transactionCurrency, payload.decimalPlaces)} (net)`
            : formatMoney(rcpt.allocatedAmount, payload.transactionCurrency, payload.decimalPlaces);

          doc.font('Helvetica').fontSize(8).fillColor('#0F172A');
          doc.text(rcpt.paymentDate, leftX + 6, y, { width: 72 });
          doc.text(rcpt.paymentNumber, leftX + 82, y, { width: 110 });
          doc.text(methodAndRef, leftX + 196, y, { width: pageWidth - 310 });
          doc.text(amountDisplay, rightX - 108, y, { width: 102, align: 'right' });
          y += 14;
          doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor('#E2E8F0').lineWidth(0.4).stroke();
          y += 4;
        }
        y += 6;
      }
    }

    // Notes & Terms
    const trimmedNotes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
    if (trimmedNotes) {
      if (y > doc.page.height - doc.page.margins.bottom - 70) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A').text('Notes', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(trimmedNotes, leftX, doc.y + 2, { width: pageWidth });
      y = doc.y + 10;
    }
    const trimmedTerms = typeof payload.terms === 'string' ? payload.terms.trim() : '';
    if (trimmedTerms) {
      if (y > doc.page.height - doc.page.margins.bottom - 70) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A').text('Terms & Conditions', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(trimmedTerms, leftX, doc.y + 2, { width: pageWidth });
      y = doc.y + 10;
    }

    // Place footer-level stamp / signature on the final page
    const needsFooterSealSpace =
      (stampBuf && (stampPlacement === 'footer_left' || stampPlacement === 'footer_right')) ||
      (signatureBuf && (signaturePlacement === 'footer_left' || signaturePlacement === 'footer_right'));
    if (needsFooterSealSpace) {
      const footerSealY = doc.page.height - doc.page.margins.bottom - 74;
      if (y > footerSealY - 8) {
        doc.addPage();
      }
      const targetSealY = doc.page.height - doc.page.margins.bottom - 74;
      const bothFooterLeft = stampBuf && signatureBuf && stampPlacement === 'footer_left' && signaturePlacement === 'footer_left';
      const bothFooterRight = stampBuf && signatureBuf && stampPlacement === 'footer_right' && signaturePlacement === 'footer_right';

      if (stampBuf && stampPlacement === 'footer_left') {
        drawStampAt(leftX, targetSealY - 12);
      }
      if (signatureBuf && signaturePlacement === 'footer_left') {
        drawSignatureAt(bothFooterLeft ? leftX + 94 : leftX, targetSealY);
      }
      if (stampBuf && stampPlacement === 'footer_right') {
        drawStampAt(bothFooterRight ? rightX - 216 : rightX - 86, targetSealY - 12);
      }
      if (signatureBuf && signaturePlacement === 'footer_right') {
        drawSignatureAt(rightX - 126, targetSealY);
      }
    }

    // Custom Footer & Optional Page Numbers across all pages
    const range = doc.bufferedPageRange();
    const customFooter = footerCfg.footerText?.trim()
      ? footerCfg.footerText.trim()
      : `Generated by OpenBiz Manager · ${payload.business.name}`;
    const showPageNumbers = footerCfg.showPageNumbers !== false;

    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - Math.max(20, doc.page.margins.bottom - 14);
      doc.moveTo(leftX, footerY - 6).lineTo(rightX, footerY - 6).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
      doc.font('Helvetica').fontSize(7.5).fillColor('#64748B').text(customFooter, leftX, footerY, {
        width: showPageNumbers ? pageWidth - 85 : pageWidth,
        align: showPageNumbers ? 'left' : 'center',
        lineBreak: false,
      });
      if (showPageNumbers) {
        doc.font('Helvetica').fontSize(7.5).fillColor('#64748B').text(`Page ${i + 1} of ${range.count}`, rightX - 80, footerY, {
          width: 80,
          align: 'right',
          lineBreak: false,
        });
      }
    }

    doc.end();
  });
}
