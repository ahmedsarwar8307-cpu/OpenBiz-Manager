import PDFDocument from 'pdfkit';
import Decimal from 'decimal.js';
import {
  formatPercentClean,
  getRealItemTaxes,
  resolveDiscountPresentation,
  resolvePaymentPresentation,
  resolveTaxPresentation,
} from '../src/lib/documentPresentation.ts';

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
    discountType?: 'none' | 'percent' | 'fixed';
    discountValue?: string;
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

function mmToPt(mm: number | undefined, fallbackMm = 14): number {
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

function wrapTextToWidth(
  doc: PDFKit.PDFDocument,
  rawText: string,
  maxWidth: number,
): string[] {
  const safeWidth = Math.max(24, maxWidth);
  const paragraphs = (rawText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines: string[] = [];

  const splitOverlongToken = (token: string): string[] => {
    if (doc.widthOfString(token) <= safeWidth) return [token];
    const parts: string[] = [];
    let chunk = '';
    for (const ch of Array.from(token)) {
      const candidate = chunk + ch;
      if (chunk.length > 0 && doc.widthOfString(candidate) > safeWidth) {
        parts.push(chunk);
        chunk = ch;
      } else {
        chunk = candidate;
      }
    }
    if (chunk) parts.push(chunk);
    return parts;
  };

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    const leadingMatch = para.match(/^[ \t]+/);
    const leading = leadingMatch ? leadingMatch[0].replace(/\t/g, '  ') : '';
    const trimmed = para.slice(leadingMatch ? leadingMatch[0].length : 0).trimEnd();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    let current = leading;

    for (const token of tokens) {
      const tokenParts = splitOverlongToken(token);
      for (const part of tokenParts) {
        if (!current || current === leading) {
          if (doc.widthOfString(current + part) <= safeWidth) {
            current += part;
          } else {
            if (current.trim().length > 0) lines.push(current);
            current = part;
          }
          continue;
        }
        const candidate = `${current} ${part}`;
        if (doc.widthOfString(candidate) <= safeWidth) {
          current = candidate;
        } else {
          lines.push(current);
          current = part;
        }
      }
    }
    lines.push(current);
  }

  return lines.length > 0 ? lines : [''];
}

export async function renderSalesDocumentPdf(payload: PdfRenderPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const marginTop = mmToPt(payload.template?.marginTopMm, 14);
    const marginRight = mmToPt(payload.template?.marginRightMm, 14);
    const marginBottom = Math.max(mmToPt(payload.template?.marginBottomMm, 14), 34);
    const marginLeft = mmToPt(payload.template?.marginLeftMm, 14);

    const doc = new PDFDocument({
      size: 'A4',
      bufferPages: true,
      margins: {
        top: marginTop,
        right: marginRight,
        bottom: marginBottom,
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
    const contentBottomY = () => doc.page.height - doc.page.margins.bottom - 12;

    const isCompact = payload.template.layoutKey === 'compact_receipt';
    const isModern = payload.template.layoutKey === 'modern_minimal';
    const accent = isModern ? '#1D4ED8' : isCompact ? '#0F766E' : '#0F172A';
    const accentTint = isModern ? '#EFF6FF' : isCompact ? '#F0FDFA' : '#F8FAFC';
    const paidColor = '#047857';
    const paidTint = '#ECFDF5';
    const paidBorder = '#A7F3D0';
    const ink = '#0F172A';
    const muted = '#475569';
    const subtle = '#64748B';
    const border = '#CBD5E1';
    const rowRule = '#E2E8F0';
    const zebraFill = '#F8FAFC';

    const headerCfg = payload.template.headerConfig ?? {};
    const footerCfg = payload.template.footerConfig ?? {};
    const showTaxId = headerCfg.showTaxId !== false;
    const showContact = headerCfg.showContact !== false;
    const showCountry = headerCfg.showCountry !== false;

    const taxPres = resolveTaxPresentation(
      payload.items,
      payload.taxLines,
      payload.taxTotal,
      payload.withholdingTotal,
      payload.additionalTaxTotal,
    );
    const discPres = resolveDiscountPresentation(payload.items, payload.discountTotal);
    const isIssuedInvoiceWithPayments =
      payload.documentType === 'invoice' &&
      payload.statusLabel.toLowerCase() === 'issued' &&
      Boolean(payload.paymentSummary);
    const payPres = isIssuedInvoiceWithPayments && payload.paymentSummary
      ? resolvePaymentPresentation(payload.paymentSummary)
      : null;

    const headerStatusText = payPres
      ? payPres.headerStatusLabel.toUpperCase()
      : payload.statusLabel.toUpperCase();

    const ensureSpace = (neededHeight: number, onNewPage?: () => number): number => {
      if (y + neededHeight > contentBottomY()) {
        doc.addPage();
        return onNewPage ? onNewPage() : doc.page.margins.top;
      }
      return y;
    };

    let y = doc.page.margins.top;

    // Optional Letterhead banner image
    const letterheadBuf = payload.template.showLetterhead
      ? decodeSupportedImageDataUrl(payload.assets?.letterheadDataUrl)
      : null;
    if (letterheadBuf) {
      try {
        doc.image(letterheadBuf, leftX, y, { fit: [pageWidth, 64] });
        y += 72;
      } catch {
        // Ignore invalid image buffer gracefully
      }
    }

    // Header: Business identity + Document heading/meta
    const logoBuf = payload.template.showLogo
      ? decodeSupportedImageDataUrl(payload.assets?.logoDataUrl)
      : null;
    let textStartX = leftX;
    let logoBottomY = y;
    if (logoBuf) {
      try {
        doc.image(logoBuf, leftX, y, { fit: [48, 48] });
        textStartX = leftX + 58;
        logoBottomY = y + 48;
      } catch {
        // Ignore invalid image buffer gracefully
      }
    }

    const rightColW = 192;
    const rightColX = rightX - rightColW;
    const bizBlockWidth = Math.max(150, pageWidth - rightColW - 14 - (textStartX - leftX));

    doc.fillColor(ink).font('Helvetica-Bold').fontSize(isCompact ? 13 : 15).text(payload.business.name, textStartX, y, {
      width: bizBlockWidth,
    });
    let bizY = doc.y + 2;
    doc.font('Helvetica').fontSize(isCompact ? 7.8 : 8.2).fillColor(muted);
    const addressLine = [
      payload.business.addressLine1,
      payload.business.city,
      payload.business.postalCode,
      showCountry ? payload.business.countryCode : null,
    ]
      .filter(Boolean)
      .join(', ');
    const contactLine = showContact
      ? [payload.business.email, payload.business.phone, payload.business.website].filter(Boolean).join(' · ')
      : null;
    const bizLines = [
      payload.business.legalName && payload.business.legalName !== payload.business.name
        ? payload.business.legalName
        : null,
      addressLine || null,
      contactLine || null,
      showTaxId && payload.business.taxRegistrationNo ? `Tax Reg: ${payload.business.taxRegistrationNo}` : null,
    ].filter(Boolean) as string[];
    for (const line of bizLines) {
      doc.text(line, textStartX, bizY, { width: bizBlockWidth });
      bizY = doc.y + 1.5;
    }
    bizY = Math.max(bizY, logoBottomY);

    // Right side document heading, number, status badge & dates
    const defaultHeading = payload.documentType === 'invoice' ? 'INVOICE' : 'QUOTATION';
    const docHeading = headerCfg.customHeading?.trim() ? headerCfg.customHeading.trim() : defaultHeading;
    doc.fillColor(accent).font('Helvetica-Bold').fontSize(isCompact ? 16 : 19).text(docHeading, rightColX, y, {
      width: rightColW,
      align: 'right',
    });
    let metaY = doc.y + 1;
    if (headerCfg.subtitleText?.trim()) {
      doc.fillColor(subtle).font('Helvetica').fontSize(7.8).text(headerCfg.subtitleText.trim(), rightColX, metaY, {
        width: rightColW,
        align: 'right',
      });
      metaY = doc.y + 1.5;
    }
    doc.fillColor(ink).font('Helvetica-Bold').fontSize(10.5).text(payload.documentNumber, rightColX, metaY, {
      width: rightColW,
      align: 'right',
    });
    metaY = doc.y + 3;

    // Compact status indicator
    doc.font('Helvetica-Bold').fontSize(7.2);
    const statusTextWidth = doc.widthOfString(headerStatusText) + 12;
    const statusBadgeX = rightX - statusTextWidth;
    const badgeFill =
      payPres?.mode === 'paid'
        ? paidTint
        : payPres?.headerStatusLabel === 'Overdue'
          ? '#FFFBEB'
          : accentTint;
    const badgeStroke =
      payPres?.mode === 'paid'
        ? paidBorder
        : payPres?.headerStatusLabel === 'Overdue'
          ? '#FCD34D'
          : border;
    const badgeTextCol =
      payPres?.mode === 'paid'
        ? paidColor
        : payPres?.headerStatusLabel === 'Overdue'
          ? '#B45309'
          : accent;

    doc.roundedRect(statusBadgeX, metaY, statusTextWidth, 13, 3).fillAndStroke(badgeFill, badgeStroke);
    doc.fillColor(badgeTextCol).text(headerStatusText, statusBadgeX, metaY + 3.2, {
      width: statusTextWidth,
      align: 'center',
      lineBreak: false,
    });
    metaY += 17;

    doc.font('Helvetica').fontSize(8).fillColor(muted);
    doc.text(`Issue Date: ${payload.issueDate}`, rightColX, metaY, { width: rightColW, align: 'right' });
    metaY = doc.y + 1.5;
    if (payload.secondaryDate) {
      doc.text(`${payload.secondaryDateLabel}: ${payload.secondaryDate}`, rightColX, metaY, {
        width: rightColW,
        align: 'right',
      });
      metaY = doc.y + 1.5;
    }

    y = Math.max(bizY, metaY) + (isCompact ? 9 : 12);
    doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor(isModern ? accent : border).lineWidth(isModern ? 1.5 : 0.75).stroke();
    y += isCompact ? 9 : 12;

    // Recipient details (left) + Currency metadata (right)
    const partyColW = Math.max(200, pageWidth - 190);
    doc.fillColor(subtle).font('Helvetica-Bold').fontSize(7.4).text(
      payload.documentType === 'invoice' ? 'BILL TO' : 'PREPARED FOR',
      leftX,
      y,
      { width: partyColW },
    );
    let partyY = doc.y + 2.5;
    doc.fillColor(ink).font('Helvetica-Bold').fontSize(10).text(payload.party.displayName, leftX, partyY, {
      width: partyColW,
    });
    partyY = doc.y + 1.5;
    doc.font('Helvetica').fontSize(isCompact ? 7.8 : 8.2).fillColor(muted);
    const partyLines = [
      payload.party.legalName && payload.party.legalName !== payload.party.displayName
        ? payload.party.legalName
        : null,
      payload.party.billingAddress,
      [payload.party.email, payload.party.phone].filter(Boolean).join(' · ') || null,
      payload.party.taxId ? `Tax ID: ${payload.party.taxId}` : null,
    ].filter(Boolean) as string[];
    for (const line of partyLines) {
      doc.text(line, leftX, partyY, { width: partyColW });
      partyY = doc.y + 1.2;
    }

    let curY = y;
    doc.font('Helvetica').fontSize(8).fillColor(muted);
    doc.text(`Currency: ${payload.transactionCurrency}`, rightColX, curY, { width: rightColW, align: 'right' });
    curY = doc.y + 1.5;
    if (payload.transactionCurrency !== payload.baseCurrency) {
      doc.text(
        `Exchange Rate: 1 ${payload.transactionCurrency} = ${payload.exchangeRate} ${payload.baseCurrency}`,
        rightColX,
        curY,
        { width: rightColW, align: 'right' },
      );
      curY = doc.y + 1.5;
    }

    y = Math.max(partyY, curY) + (isCompact ? 10 : 14);

    // Dynamic line items table columns (omit Discount & Tax columns when inapplicable)
    const showDiscCol = discPres.showDiscountColumn;
    const showTaxCol = taxPres.showTaxColumn;
    const colIdxW = 22;
    const colQtyW = 50;
    const colPriceW = 76;
    const colDiscW = showDiscCol ? 68 : 0;
    const colTaxW = showTaxCol ? 78 : 0;
    const colTotalW = 84;
    const colDescW = Math.max(120, pageWidth - colIdxW - colQtyW - colPriceW - colDiscW - colTaxW - colTotalW);

    const colIdxX = leftX;
    const colDescX = colIdxX + colIdxW;
    const colQtyX = colDescX + colDescW;
    const colPriceX = colQtyX + colQtyW;
    const colDiscX = colPriceX + colPriceW;
    const colTaxX = colDiscX + colDiscW;
    const colTotalX = colTaxX + colTaxW;

    const tableHeaderH = isCompact ? 19 : 21;
    const drawTableHeader = (topY: number) => {
      doc.rect(leftX, topY, pageWidth, tableHeaderH).fill(accent);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.6);
      const ty = topY + (isCompact ? 5.5 : 6.5);
      doc.text('#', colIdxX + 4, ty, { width: colIdxW - 6, lineBreak: false });
      doc.text('Description', colDescX + 4, ty, { width: colDescW - 8, lineBreak: false });
      doc.text('Qty', colQtyX, ty, { width: colQtyW - 4, align: 'right', lineBreak: false });
      doc.text('Unit Price', colPriceX, ty, { width: colPriceW - 4, align: 'right', lineBreak: false });
      if (showDiscCol) {
        doc.text('Discount', colDiscX, ty, { width: colDiscW - 4, align: 'right', lineBreak: false });
      }
      if (showTaxCol) {
        doc.text('Tax', colTaxX, ty, { width: colTaxW - 4, align: 'right', lineBreak: false });
      }
      doc.text('Amount', colTotalX, ty, { width: colTotalW - 6, align: 'right', lineBreak: false });
      return topY + tableHeaderH;
    };

    y = drawTableHeader(y);

    const itemPadV = isCompact ? 4.5 : 6;
    const descFontSize = isCompact ? 7.8 : 8.3;
    const usableTablePageH = () => contentBottomY() - (doc.page.margins.top + tableHeaderH);

    for (let idx = 0; idx < payload.items.length; idx++) {
      const item = payload.items[idx];
      const realTaxes = getRealItemTaxes(item);
      let taxCellText = '';
      if (showTaxCol) {
        if (realTaxes.length > 0) {
          taxCellText = realTaxes
            .map((t) => {
              const isWht = Boolean(t.isWithholding || t.taxType === 'withholding');
              const sign = isWht ? '-' : '';
              const catTag = t.taxCategory === 'zero_rated' ? ' (0% ZR)' : t.taxCategory === 'exempt' ? ' (Ex.)' : '';
              return `${sign}${formatPercentClean(t.ratePercent)}% ${t.taxName}${catTag}`;
            })
            .join('\n');
        } else if (new Decimal(item.taxRatePercent || 0).gt(0)) {
          taxCellText = `${formatPercentClean(item.taxRatePercent)}%${item.taxRateName ? ` ${item.taxRateName}` : ''}`;
        } else {
          taxCellText = '—';
        }
      }

      let discCellText = '';
      if (showDiscCol) {
        if (new Decimal(item.discountAmount || 0).gt(0)) {
          const amtStr = formatMoney(item.discountAmount, payload.transactionCurrency, payload.decimalPlaces);
          if (item.discountType === 'percent' && new Decimal(item.discountValue || 0).gt(0)) {
            discCellText = `${formatPercentClean(item.discountValue)}%\n-${amtStr}`;
          } else {
            discCellText = `-${amtStr}`;
          }
        } else {
          discCellText = '—';
        }
      }

      const qtyStr = `${new Decimal(item.quantity).toString()}${item.unitSymbol ? ` ${item.unitSymbol}` : ''}`;
      const priceStr = formatMoney(item.unitPrice, payload.transactionCurrency, payload.decimalPlaces);
      const totalStr = formatMoney(item.lineTotal, payload.transactionCurrency, payload.decimalPlaces);

      const drawRowMetadata = (cellY: number) => {
        doc.fillColor(subtle).font('Helvetica').fontSize(isCompact ? 7.5 : 7.8).text(String(idx + 1), colIdxX + 4, cellY, {
          width: colIdxW - 6,
          lineBreak: false,
        });
        doc.fillColor(ink).font('Helvetica').fontSize(isCompact ? 7.8 : 8.2);
        doc.text(qtyStr, colQtyX, cellY, { width: colQtyW - 4, align: 'right' });
        doc.text(priceStr, colPriceX, cellY, { width: colPriceW - 4, align: 'right' });
        if (showDiscCol) {
          doc.fillColor(muted).font('Helvetica').fontSize(7.2).text(discCellText, colDiscX, cellY, {
            width: colDiscW - 4,
            align: 'right',
          });
        }
        if (showTaxCol) {
          doc.fillColor(muted).font('Helvetica').fontSize(7.2).text(taxCellText, colTaxX, cellY, {
            width: colTaxW - 4,
            align: 'right',
          });
        }
        doc.fillColor(ink).font('Helvetica-Bold').fontSize(isCompact ? 7.8 : 8.3).text(totalStr, colTotalX, cellY, {
          width: colTotalW - 6,
          align: 'right',
        });
      };

      doc.font('Helvetica').fontSize(descFontSize);
      const lineH = doc.currentLineHeight(true);
      const descLines = wrapTextToWidth(doc, item.description, colDescW - 8);
      const skuH = item.sku ? 9.5 : 0;
      const taxH = showTaxCol ? doc.font('Helvetica').fontSize(7.2).heightOfString(taxCellText, { width: colTaxW - 4 }) : 0;
      const discH = showDiscCol ? doc.font('Helvetica').fontSize(7.2).heightOfString(discCellText, { width: colDiscW - 4 }) : 0;
      const metaH = Math.max(taxH, discH, 10.5);
      const fullRowContentH = Math.max(descLines.length * lineH + skuH, metaH);
      const fullRowH = fullRowContentH + itemPadV * 2;

      if (fullRowH <= usableTablePageH()) {
        y = ensureSpace(fullRowH, () => drawTableHeader(doc.page.margins.top));
        if (idx % 2 === 1) {
          doc.rect(leftX, y, pageWidth, fullRowH).fill(zebraFill);
        }
        const cellY = y + itemPadV;
        drawRowMetadata(cellY);

        doc.fillColor(ink).font('Helvetica').fontSize(descFontSize);
        let textY = cellY;
        for (const descLine of descLines) {
          if (descLine.length > 0) {
            doc.text(descLine, colDescX + 4, textY, { width: colDescW - 8, lineBreak: false });
          }
          textY += lineH;
        }
        if (item.sku) {
          doc.fillColor(subtle).font('Helvetica').fontSize(7).text(`SKU: ${item.sku}`, colDescX + 4, textY + 1, {
            width: colDescW - 8,
            lineBreak: false,
          });
        }

        y += fullRowH;
        doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor(rowRule).lineWidth(0.5).stroke();
      } else {
        // Ultra-tall single item description: safely paginate across pages with repeated table headers
        const minFirstChunkH = Math.max(metaH, lineH * 2) + itemPadV * 2;
        y = ensureSpace(minFirstChunkH, () => drawTableHeader(doc.page.margins.top));

        let cursor = 0;
        let isFirstChunk = true;
        let skuDrawn = !item.sku;

        while (cursor < descLines.length || !skuDrawn) {
          const remaining = descLines.length - cursor;
          const availInnerH = contentBottomY() - y - itemPadV * 2;

          if (availInnerH < lineH) {
            doc.addPage();
            y = drawTableHeader(doc.page.margins.top);
            continue;
          }

          let takeCount = 0;
          let drawSkuHere = false;
          if (remaining > 0) {
            const maxLines = Math.max(1, Math.floor(availInnerH / lineH));
            takeCount = Math.min(remaining, maxLines);
            if (takeCount === remaining && !skuDrawn) {
              if (takeCount * lineH + skuH <= availInnerH) {
                drawSkuHere = true;
              }
            }
          } else if (!skuDrawn) {
            if (skuH <= availInnerH) {
              drawSkuHere = true;
            } else {
              doc.addPage();
              y = drawTableHeader(doc.page.margins.top);
              continue;
            }
          }

          const slice = descLines.slice(cursor, cursor + takeCount);
          const chunkContentH = Math.max(
            slice.length * lineH + (drawSkuHere ? skuH : 0),
            isFirstChunk ? metaH : 0,
          );
          const chunkH = chunkContentH + itemPadV * 2;

          if (idx % 2 === 1) {
            doc.rect(leftX, y, pageWidth, chunkH).fill(zebraFill);
          }

          const cellY = y + itemPadV;
          if (isFirstChunk) {
            drawRowMetadata(cellY);
            isFirstChunk = false;
          }

          doc.fillColor(ink).font('Helvetica').fontSize(descFontSize);
          let textY = cellY;
          for (const descLine of slice) {
            if (descLine.length > 0) {
              doc.text(descLine, colDescX + 4, textY, { width: colDescW - 8, lineBreak: false });
            }
            textY += lineH;
          }
          if (drawSkuHere && item.sku) {
            doc.fillColor(subtle).font('Helvetica').fontSize(7).text(`SKU: ${item.sku}`, colDescX + 4, textY + 1, {
              width: colDescW - 8,
              lineBreak: false,
            });
            skuDrawn = true;
          }

          cursor += takeCount;
          y += chunkH;

          if (cursor < descLines.length || !skuDrawn) {
            doc.addPage();
            y = drawTableHeader(doc.page.margins.top);
          }
        }

        doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor(rowRule).lineWidth(0.5).stroke();
      }
    }

    // Build totals summary rows conditionally (no zero tax/discount clutter!)
    const computedTaxable = new Decimal(payload.taxableAmount ?? payload.subtotal ?? 0);
    const computedGross =
      payload.grossTotal !== undefined
        ? new Decimal(payload.grossTotal || 0)
        : new Decimal(payload.grandTotal || 0).plus(taxPres.computedWithholding);

    const summaryRows: Array<{ label: string; value: string; bold?: boolean; tone?: 'muted' | 'ink' | 'warn'; dividerBefore?: boolean }> = [];
    summaryRows.push({
      label: 'Subtotal',
      value: formatMoney(payload.subtotal, payload.transactionCurrency, payload.decimalPlaces),
    });

    if (discPres.hasDiscount && new Decimal(payload.discountTotal || 0).gt(0)) {
      summaryRows.push({
        label: discPres.summaryDiscountLabel,
        value: `-${formatMoney(payload.discountTotal, payload.transactionCurrency, payload.decimalPlaces)}`,
      });
    }

    if (taxPres.showTaxableAmount) {
      summaryRows.push({
        label: 'Taxable Amount',
        value: formatMoney(computedTaxable.toString(), payload.transactionCurrency, payload.decimalPlaces),
        tone: 'ink',
      });
    }

    for (const tl of taxPres.visibleTaxLines) {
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
      summaryRows.push({
        label: `${tl.taxName} (${formatPercentClean(tl.ratePercent)}%${tag})`,
        value: formattedVal,
        tone: isWht ? 'warn' : 'muted',
      });
    }

    if (taxPres.showAdditionalTaxTotal) {
      summaryRows.push({
        label: 'Total Additional Taxes',
        value: formatMoney(taxPres.computedAdditionalTax.toString(), payload.transactionCurrency, payload.decimalPlaces),
        tone: 'ink',
        dividerBefore: true,
      });
    }

    if (taxPres.hasWithholdingSection) {
      summaryRows.push({
        label: 'Gross Amount',
        value: formatMoney(computedGross.toString(), payload.transactionCurrency, payload.decimalPlaces),
        tone: 'ink',
      });
      summaryRows.push({
        label: 'Withholding Deductions',
        value: `-${formatMoney(taxPres.computedWithholding.toString(), payload.transactionCurrency, payload.decimalPlaces)}`,
        tone: 'warn',
      });
    }

    const totalLabel =
      payload.documentType === 'invoice' && payPres?.mode !== 'paid'
        ? 'Final Amount Payable'
        : 'Total Amount';
    const hasBaseEquivalent = payload.transactionCurrency !== payload.baseCurrency;

    // Resolve Stamp & Signature images
    const stampBuf = payload.template.showStamp
      ? decodeSupportedImageDataUrl(payload.assets?.stampDataUrl)
      : null;
    const signatureBuf = payload.template.showSignature
      ? decodeSupportedImageDataUrl(payload.assets?.signatureDataUrl)
      : null;
    const stampPlacement: StampSignaturePlacement = payload.template.stampPlacement ?? 'totals_left';
    const signaturePlacement: StampSignaturePlacement = payload.template.signaturePlacement ?? 'totals_right';

    const estimatedTotalsH =
      summaryRows.length * 15 +
      26 +
      (hasBaseEquivalent ? 14 : 0) +
      ((stampBuf && stampPlacement === 'totals_right') || (signatureBuf && signaturePlacement === 'totals_right') ? 68 : 0);

    y += 12;
    y = ensureSpace(estimatedTotalsH);
    const totalsStartY = y;

    const summaryW = 248;
    const summaryX = rightX - summaryW;
    const labelW = 144;
    const valW = summaryW - labelW;

    for (const row of summaryRows) {
      if (row.dividerBefore) {
        doc.moveTo(summaryX, y - 1).lineTo(rightX, y - 1).strokeColor(rowRule).lineWidth(0.5).stroke();
        y += 3;
      }
      const labelColor = row.tone === 'warn' ? '#B45309' : row.tone === 'ink' ? ink : muted;
      const valColor = row.tone === 'warn' ? '#B45309' : ink;
      doc.font('Helvetica').fontSize(8.2).fillColor(labelColor);
      const lh = doc.heightOfString(row.label, { width: labelW });
      doc.text(row.label, summaryX, y, { width: labelW, align: 'left' });
      doc.fillColor(valColor).text(row.value, summaryX + labelW, y, { width: valW, align: 'right' });
      y += Math.max(13.5, lh + 3);
    }

    // Highlighted final total row
    y += 2;
    doc.moveTo(summaryX, y).lineTo(rightX, y).strokeColor(accent).lineWidth(1.25).stroke();
    y += 5;
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(ink);
    doc.text(totalLabel, summaryX, y, { width: labelW - 10, align: 'left' });
    doc.fillColor(isModern ? accent : ink).text(
      formatMoney(payload.grandTotal, payload.transactionCurrency, payload.decimalPlaces),
      summaryX + labelW - 10,
      y,
      { width: valW + 10, align: 'right' },
    );
    y += 17;

    if (hasBaseEquivalent) {
      doc.font('Helvetica').fontSize(7.5).fillColor(subtle).text(
        `Base Equivalent (${payload.baseCurrency}): ${formatMoney(payload.baseGrandTotal, payload.baseCurrency, payload.decimalPlaces)}`,
        summaryX,
        y,
        { width: summaryW, align: 'right' },
      );
      y += 13;
    }

    const totalsEndY = y;

    // Stamp & Signature helpers
    const drawStampAt = (xPos: number, yPos: number) => {
      if (!stampBuf) return;
      try {
        doc.image(stampBuf, xPos, yPos, { fit: [76, 76] });
      } catch {
        // Ignore invalid image buffer gracefully
      }
    };

    const drawSignatureAt = (xPos: number, yPos: number) => {
      if (!signatureBuf) return;
      try {
        doc.image(signatureBuf, xPos, yPos, { fit: [116, 40] });
        doc.moveTo(xPos, yPos + 42).lineTo(xPos + 120, yPos + 42).strokeColor(border).lineWidth(0.6).stroke();
        doc.font('Helvetica').fontSize(7.2).fillColor(subtle).text('Authorized Signature', xPos, yPos + 45, {
          width: 120,
          align: 'center',
          lineBreak: false,
        });
      } catch {
        // Ignore invalid image buffer gracefully
      }
    };

    let sectionEndY = totalsEndY;
    const bothShareTotalsLeft = stampBuf && signatureBuf && stampPlacement === 'totals_left' && signaturePlacement === 'totals_left';
    const bothShareTotalsRight = stampBuf && signatureBuf && stampPlacement === 'totals_right' && signaturePlacement === 'totals_right';

    if (stampBuf && stampPlacement === 'totals_left') {
      drawStampAt(leftX, totalsStartY);
      sectionEndY = Math.max(sectionEndY, totalsStartY + 78);
    }
    if (signatureBuf && signaturePlacement === 'totals_left') {
      const sigX = bothShareTotalsLeft ? leftX + 86 : leftX;
      drawSignatureAt(sigX, totalsStartY + 4);
      sectionEndY = Math.max(sectionEndY, totalsStartY + 58);
    }
    if (stampBuf && stampPlacement === 'totals_right') {
      const stX = bothShareTotalsRight ? rightX - 208 : rightX - 80;
      drawStampAt(stX, totalsEndY + 4);
      sectionEndY = Math.max(sectionEndY, totalsEndY + 82);
    }
    if (signatureBuf && signaturePlacement === 'totals_right') {
      drawSignatureAt(rightX - 122, totalsEndY + 6);
      sectionEndY = Math.max(sectionEndY, totalsEndY + 64);
    }

    y = sectionEndY + 12;

    // Scenario-aware Payment Summary & Receipt History (Issued Invoices ONLY — never on Quotations!)
    if (payload.documentType === 'invoice' && payload.paymentSummary && payPres) {
      const ps = payload.paymentSummary;
      const summaryLines: Array<{ label: string; value: string; bold?: boolean; color?: string }> = [];
      if (payPres.showPaidToDateRow) {
        summaryLines.push({
          label: 'Amount Received / Paid to Date',
          value: formatMoney(ps.netAmountPaid, payload.transactionCurrency, payload.decimalPlaces),
          color: paidColor,
        });
      }
      if (payPres.showCreditAppliedRow) {
        summaryLines.push({
          label: 'Credit Notes Applied',
          value: formatMoney(ps.creditApplied, payload.transactionCurrency, payload.decimalPlaces),
        });
      }
      if (payPres.showBalanceDueRow) {
        summaryLines.push({
          label: 'Outstanding Balance Due',
          value: formatMoney(ps.balanceDue, payload.transactionCurrency, payload.decimalPlaces),
          bold: true,
        });
      }

      const boxHeight = payPres.mode === 'paid' && summaryLines.length === 0
        ? 30
        : 26 + summaryLines.length * 14 + (payPres.showPaidInFullNotice ? 14 : 0);

      y = ensureSpace(boxHeight + 8);
      doc
        .roundedRect(leftX, y, pageWidth, boxHeight, 4)
        .fillAndStroke(payPres.mode === 'paid' ? paidTint : '#F8FAFC', payPres.mode === 'paid' ? paidBorder : border);

      doc.font('Helvetica-Bold').fontSize(8).fillColor(payPres.mode === 'paid' ? paidColor : ink).text(
        payPres.mode === 'paid' ? 'PAYMENT STATUS: PAID' : 'PAYMENT SUMMARY',
        leftX + 10,
        y + 8,
      );
      if (payPres.mode === 'paid') {
        doc.font('Helvetica').fontSize(8).fillColor(paidColor).text(
          'Paid in full — no balance due.',
          rightX - 200,
          y + 8,
          { width: 190, align: 'right' },
        );
      } else {
        doc.font('Helvetica-Bold').fontSize(8).fillColor(payPres.statusLabel === 'Overdue' ? '#B45309' : accent).text(
          payPres.statusLabel,
          rightX - 150,
          y + 8,
          { width: 140, align: 'right' },
        );
      }

      let psY = y + 23;
      for (const line of summaryLines) {
        doc.font(line.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.2).fillColor(line.bold ? ink : muted).text(
          line.label,
          leftX + 10,
          psY,
          { width: 240 },
        );
        doc.font(line.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.2).fillColor(line.color ?? ink).text(
          line.value,
          rightX - 190,
          psY,
          { width: 180, align: 'right' },
        );
        psY += 14;
      }

      y += boxHeight + 10;

      if (payPres.showReceiptsTable) {
        const drawReceiptsHeader = (topY: number) => {
          doc.font('Helvetica-Bold').fontSize(7.4).fillColor(subtle).text('PAYMENTS RECEIVED', leftX, topY);
          const barY = topY + 11;
          doc.rect(leftX, barY, pageWidth, 16).fill(accent);
          doc.font('Helvetica-Bold').fontSize(7.3).fillColor('#FFFFFF');
          doc.text('Date', leftX + 6, barY + 4.5, { width: 68, lineBreak: false });
          doc.text('Receipt #', leftX + 78, barY + 4.5, { width: 108, lineBreak: false });
          doc.text('Method / Reference', leftX + 190, barY + 4.5, { width: pageWidth - 300, lineBreak: false });
          doc.text('Amount', rightX - 104, barY + 4.5, { width: 98, align: 'right', lineBreak: false });
          return barY + 19;
        };

        y = ensureSpace(50);
        y = drawReceiptsHeader(y);

        for (const rcpt of ps.receipts) {
          y = ensureSpace(18, () => drawReceiptsHeader(doc.page.margins.top));
          const methodAndRef = rcpt.referenceNo
            ? `${formatMethodLabel(rcpt.paymentMethod)} · Ref: ${rcpt.referenceNo}`
            : formatMethodLabel(rcpt.paymentMethod);
          const hasRefund = new Decimal(rcpt.refundedAmount || 0).gt(0);
          const amountDisplay = hasRefund
            ? `${formatMoney(rcpt.netAllocatedAmount, payload.transactionCurrency, payload.decimalPlaces)} (net)`
            : formatMoney(rcpt.allocatedAmount, payload.transactionCurrency, payload.decimalPlaces);

          doc.font('Helvetica').fontSize(7.9).fillColor(ink);
          doc.text(rcpt.paymentDate, leftX + 6, y, { width: 68 });
          doc.text(rcpt.paymentNumber, leftX + 78, y, { width: 108 });
          doc.text(methodAndRef, leftX + 190, y, { width: pageWidth - 300 });
          doc.text(amountDisplay, rightX - 104, y, { width: 98, align: 'right' });
          y += 13;
          doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor(rowRule).lineWidth(0.4).stroke();
          y += 4;
        }
        y += 6;
      }
    }

    // Notes & Terms (preserve verbatim saved contractual terms)
    const trimmedNotes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
    if (trimmedNotes) {
      doc.font('Helvetica').fontSize(8);
      const notesH = doc.heightOfString(trimmedNotes, { width: pageWidth }) + 18;
      y = ensureSpace(Math.min(notesH, 80));
      doc.font('Helvetica-Bold').fontSize(8).fillColor(ink).text('Notes', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(trimmedNotes, leftX, doc.y + 2, { width: pageWidth });
      y = doc.y + 10;
    }

    const trimmedTerms = typeof payload.terms === 'string' ? payload.terms.trim() : '';
    if (trimmedTerms) {
      doc.font('Helvetica').fontSize(8);
      const termsH = doc.heightOfString(trimmedTerms, { width: pageWidth }) + 18;
      y = ensureSpace(Math.min(termsH, 90));
      doc.font('Helvetica-Bold').fontSize(8).fillColor(ink).text('Terms & Conditions', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(trimmedTerms, leftX, doc.y + 2, { width: pageWidth });
      y = doc.y + 10;
    }

    // Footer-level stamp / signature placed cleanly on final page without forcing extra blank pages
    const needsFooterSealSpace =
      (stampBuf && (stampPlacement === 'footer_left' || stampPlacement === 'footer_right')) ||
      (signatureBuf && (signaturePlacement === 'footer_left' || signaturePlacement === 'footer_right'));
    if (needsFooterSealSpace) {
      const footerSealHeight = 68;
      y = ensureSpace(footerSealHeight);
      const targetSealY = Math.max(y, contentBottomY() - footerSealHeight);
      const bothFooterLeft = stampBuf && signatureBuf && stampPlacement === 'footer_left' && signaturePlacement === 'footer_left';
      const bothFooterRight = stampBuf && signatureBuf && stampPlacement === 'footer_right' && signaturePlacement === 'footer_right';

      if (stampBuf && stampPlacement === 'footer_left') {
        drawStampAt(leftX, targetSealY);
      }
      if (signatureBuf && signaturePlacement === 'footer_left') {
        drawSignatureAt(bothFooterLeft ? leftX + 86 : leftX, targetSealY + 8);
      }
      if (stampBuf && stampPlacement === 'footer_right') {
        drawStampAt(bothFooterRight ? rightX - 208 : rightX - 80, targetSealY);
      }
      if (signatureBuf && signaturePlacement === 'footer_right') {
        drawSignatureAt(rightX - 122, targetSealY + 8);
      }
    }

    // Custom Footer & Accurate Page Numbers across all buffered pages.
    // CRITICAL: Temporarily set page.margins.bottom = 0 while drawing footer text inside
    // the reserved bottom margin zone so PDFKit never triggers automatic addPage() calls
    // (which previously created blank trailing pages after "Page 1 of 1").
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    const customFooter = footerCfg.footerText?.trim()
      ? footerCfg.footerText.trim()
      : payload.business.name;
    const showPageNumbers = footerCfg.showPageNumbers !== false;

    for (let i = range.start; i < range.start + totalPages; i++) {
      doc.switchToPage(i);
      const savedBottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;

      const footerY = doc.page.height - Math.max(20, savedBottomMargin - 12);
      doc.moveTo(leftX, footerY - 5).lineTo(rightX, footerY - 5).strokeColor(rowRule).lineWidth(0.5).stroke();
      doc.font('Helvetica').fontSize(7.4).fillColor(subtle).text(customFooter, leftX, footerY, {
        width: showPageNumbers ? pageWidth - 85 : pageWidth,
        align: showPageNumbers ? 'left' : 'center',
        lineBreak: false,
      });
      if (showPageNumbers) {
        doc.font('Helvetica').fontSize(7.4).fillColor(subtle).text(`Page ${i + 1} of ${totalPages}`, rightX - 80, footerY, {
          width: 80,
          align: 'right',
          lineBreak: false,
        });
      }

      doc.page.margins.bottom = savedBottomMargin;
    }

    doc.end();
  });
}
