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
    taxRatePercent: string;
    lineSubtotal: string;
    lineTaxAmount: string;
    lineTotal: string;
  }>;
  taxLines: Array<{
    taxName: string;
    taxType: string;
    ratePercent: string;
    taxableAmount: string;
    taxAmount: string;
  }>;
  assets?: {
    logoDataUrl?: string | null;
    letterheadDataUrl?: string | null;
    stampDataUrl?: string | null;
    signatureDataUrl?: string | null;
  };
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
    const marginTop = mmToPt(payload.template.marginTopMm, 15);
    const marginRight = mmToPt(payload.template.marginRightMm, 15);
    const marginBottom = mmToPt(payload.template.marginBottomMm, 15);
    const marginLeft = mmToPt(payload.template.marginLeftMm, 15);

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
      [payload.business.addressLine1, payload.business.city, payload.business.postalCode, payload.business.countryCode]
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
    const colDescW = pageWidth - 255;
    const colQtyX = leftX + colDescW;
    const colPriceX = colQtyX + 52;
    const colTaxX = colPriceX + 70;
    const colTotalX = colTaxX + 53;

    const drawTableHeader = (topY: number) => {
      doc.rect(leftX, topY, pageWidth, 22).fill(accent);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      doc.text('Description', leftX + 6, topY + 7, { width: colDescW - 10 });
      doc.text('Qty', colQtyX, topY + 7, { width: 48, align: 'right' });
      doc.text('Unit Price', colPriceX, topY + 7, { width: 66, align: 'right' });
      doc.text('Tax', colTaxX, topY + 7, { width: 48, align: 'right' });
      doc.text('Total', colTotalX, topY + 7, { width: 80, align: 'right' });
      return topY + 26;
    };

    y = drawTableHeader(y);

    for (const item of payload.items) {
      const descText = item.sku ? `${item.description}\nSKU: ${item.sku}` : item.description;
      doc.font('Helvetica').fontSize(isCompact ? 8 : 8.5);
      const rowHeight = Math.max(isCompact ? 18 : 22, doc.heightOfString(descText, { width: colDescW - 10 }) + 10);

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
      doc.text(qtyStr, colQtyX, y + 3, { width: 48, align: 'right' });
      doc.text(formatMoney(item.unitPrice, payload.transactionCurrency, payload.decimalPlaces), colPriceX, y + 3, {
        width: 66,
        align: 'right',
      });
      doc.text(`${new Decimal(item.taxRatePercent).toFixed(2)}%`, colTaxX, y + 3, { width: 48, align: 'right' });
      doc.font('Helvetica-Bold').text(
        formatMoney(item.lineTotal, payload.transactionCurrency, payload.decimalPlaces),
        colTotalX,
        y + 3,
        { width: 80, align: 'right' },
      );

      y += rowHeight;
      doc.moveTo(leftX, y).lineTo(rightX, y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
      y += 4;
    }

    y += 12;
    if (y > doc.page.height - doc.page.margins.bottom - 150) {
      doc.addPage();
      y = doc.page.margins.top;
    }

    const totalsStartY = y;

    // Totals summary block on right
    const summaryX = rightX - 220;
    const drawSummaryRow = (label: string, val: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 8.5).fillColor(bold ? '#0F172A' : muted);
      doc.text(label, summaryX, y, { width: 110, align: 'left' });
      doc.fillColor('#0F172A').text(val, summaryX + 110, y, { width: 110, align: 'right' });
      y += bold ? 18 : 14;
    };

    drawSummaryRow('Subtotal', formatMoney(payload.subtotal, payload.transactionCurrency, payload.decimalPlaces));
    if (new Decimal(payload.discountTotal || 0).gt(0)) {
      drawSummaryRow('Discount', `-${formatMoney(payload.discountTotal, payload.transactionCurrency, payload.decimalPlaces)}`);
    }
    for (const tl of payload.taxLines) {
      drawSummaryRow(
        `${tl.taxName} (${new Decimal(tl.ratePercent).toFixed(2)}%)`,
        formatMoney(tl.taxAmount, payload.transactionCurrency, payload.decimalPlaces),
      );
    }
    if (payload.taxLines.length === 0) {
      drawSummaryRow('Tax', formatMoney(payload.taxTotal, payload.transactionCurrency, payload.decimalPlaces));
    }

    doc.moveTo(summaryX, y).lineTo(rightX, y).strokeColor(border).lineWidth(0.75).stroke();
    y += 6;
    drawSummaryRow('Grand Total', formatMoney(payload.grandTotal, payload.transactionCurrency, payload.decimalPlaces), true);

    if (payload.transactionCurrency !== payload.baseCurrency) {
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(
        `Base Equivalent (${payload.baseCurrency}): ${formatMoney(payload.baseGrandTotal, payload.baseCurrency, payload.decimalPlaces)}`,
        summaryX,
        y,
        { width: 220, align: 'right' },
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

    // Notes & Terms
    y = Math.max(extraBelowTotalsY + 14, doc.y + 14);
    if (payload.notes) {
      if (y > doc.page.height - doc.page.margins.bottom - 70) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A').text('Notes', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(payload.notes, leftX, doc.y + 2, { width: pageWidth });
      y = doc.y + 10;
    }
    if (payload.terms) {
      if (y > doc.page.height - doc.page.margins.bottom - 70) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0F172A').text('Terms & Conditions', leftX, y);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(payload.terms, leftX, doc.y + 2, { width: pageWidth });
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
