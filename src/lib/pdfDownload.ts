import { buildWhatsAppHref } from './documentPresentation';

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ensurePdfBlob(blob: Blob): Blob {
  if (blob.type === 'application/pdf') return blob;
  return new Blob([blob], { type: 'application/pdf' });
}

export type PdfShareOutcome =
  | { status: 'shared'; fileName: string }
  | { status: 'cancelled'; fileName: string }
  | { status: 'downloaded_fallback'; fileName: string; whatsappUrl?: string };

export interface SharePdfOptions {
  blob: Blob;
  fileName: string;
  title: string;
  text: string;
  channel: 'native' | 'whatsapp';
  phone?: string | null;
}

export function canSharePdfFile(file: File): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareDocumentPdfFile(options: SharePdfOptions): Promise<PdfShareOutcome> {
  const pdfBlob = ensurePdfBlob(options.blob);
  const file = new File([pdfBlob], options.fileName, { type: 'application/pdf' });

  if (canSharePdfFile(file)) {
    try {
      await navigator.share({
        title: options.title,
        text: options.text,
        files: [file],
      });
      return { status: 'shared', fileName: options.fileName };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') {
        return { status: 'cancelled', fileName: options.fileName };
      }
      throw err;
    }
  }

  // Fallback when native PDF file sharing is unsupported: download the actual PDF file.
  triggerBlobDownload(pdfBlob, options.fileName);
  const whatsappUrl =
    options.channel === 'whatsapp'
      ? buildWhatsAppHref(options.text, options.phone)
      : undefined;

  return {
    status: 'downloaded_fallback',
    fileName: options.fileName,
    whatsappUrl,
  };
}
