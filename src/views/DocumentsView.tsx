import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, FolderOpen, LayoutTemplate, Settings } from 'lucide-react';
import type { NavRoute } from '../components/AppShell';
import type { OpenBizRepository } from '../data/repository';
import { triggerBlobDownload } from '../lib/pdfDownload';
import type {
  BusinessWorkspaceSnapshot,
  DocumentFileRecord,
  DocumentTemplate,
  SalesDocumentType,
} from '../types/openbiz';

interface DocumentsViewProps {
  repo: OpenBizRepository;
  snapshot: BusinessWorkspaceSnapshot;
  onRefreshSnapshot: () => Promise<void>;
  onNavigate: (route: NavRoute) => void;
  onOpenBrandingSettings?: () => void;
}

export const DocumentsView: React.FC<DocumentsViewProps> = ({
  repo,
  snapshot,
  onRefreshSnapshot,
  onNavigate,
  onOpenBrandingSettings,
}) => {
  const [activeTab, setActiveTab] = useState<'archive' | 'templates'>('archive');
  const [filterType, setFilterType] = useState<SalesDocumentType | 'all'>('all');
  const [files, setFiles] = useState<DocumentFileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await repo.listDocumentFiles(
        snapshot.business.id,
        filterType === 'all' ? undefined : filterType,
      );
      setFiles(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load PDF archive.');
    } finally {
      setLoading(false);
    }
  }, [repo, snapshot.business.id, filterType]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  const handleDownloadArchived = async (file: DocumentFileRecord) => {
    setError(null);
    try {
      const blob = await repo.downloadArchivedDocumentFile(snapshot.business.id, file);
      triggerBlobDownload(blob, file.fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download archived PDF.');
    }
  };

  const handleUpdateTemplate = async (
    tmpl: DocumentTemplate,
    patch: Partial<{
      layoutKey: DocumentTemplate['layoutKey'];
      showLogo: boolean;
      showLetterhead: boolean;
      showStamp: boolean;
      showSignature: boolean;
      headerConfig: Partial<DocumentTemplate['headerConfig']>;
    }>,
  ) => {
    setSavingId(tmpl.id);
    setError(null);
    setNotice(null);
    try {
      await repo.saveDocumentTemplate(snapshot.business.id, tmpl.id, patch);
      setNotice(`Saved template preferences for ${tmpl.documentType}.`);
      await onRefreshSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update template.');
    } finally {
      setSavingId(null);
    }
  };

  const salesTemplates = snapshot.templates.filter(
    (t) => t.documentType === 'quotation' || t.documentType === 'invoice',
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Documents &amp; Templates</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Archive of server-generated PDFs and per-business layout controls for quotations and invoices.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('archive')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium border ${
              activeTab === 'archive'
                ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            PDF Archive
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('templates')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium border ${
              activeTab === 'templates'
                ? 'bg-slate-900 dark:bg-blue-600 text-white border-slate-900 dark:border-blue-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            <LayoutTemplate className="h-3.5 w-3.5" />
            PDF Templates
          </button>
        </div>
      </div>

      {notice ? (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/60 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {activeTab === 'archive' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Filter by type:</span>
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as SalesDocumentType | 'all')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="all">All Documents</option>
                <option value="quotation">Quotations</option>
                <option value="invoice">Invoices</option>
              </select>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => onNavigate('quotations')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Open Quotations
              </button>
              <button
                type="button"
                onClick={() => onNavigate('invoices')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Open Invoices
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading PDF archive...</div>
            ) : files.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <FileText className="h-7 w-7 text-slate-400 mx-auto" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No generated PDFs yet</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Download a server-generated PDF from any Quotation or Invoice to archive it here with its SHA-256 checksum.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Document #</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">File Name</th>
                      <th className="py-3 px-4">Template</th>
                      <th className="py-3 px-4 text-right">Size</th>
                      <th className="py-3 px-4">Generated</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {files.map((f) => (
                      <tr key={f.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100 tabular-nums-mono">
                          {f.documentNumber}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-600 dark:text-slate-300">
                          {f.documentType}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800 dark:text-slate-200">{f.fileName}</div>
                          {f.sha256Hex ? (
                            <div className="text-[10px] text-slate-400 tabular-nums-mono">
                              SHA-256: {f.sha256Hex.slice(0, 16)}…
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{f.templateKey}</td>
                        <td className="py-3 px-4 text-right tabular-nums-mono text-slate-600 dark:text-slate-300">
                          {(f.fileSizeBytes / 1024).toFixed(1)} KB
                        </td>
                        <td className="py-3 px-4 tabular-nums-mono text-slate-500 dark:text-slate-400">
                          {f.createdAt.slice(0, 16).replace('T', ' ')}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => handleDownloadArchived(f)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Download className="h-3 w-3" />
                            Download
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {salesTemplates.map((tmpl) => (
            <section
              key={tmpl.id}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 capitalize">
                    {tmpl.documentType} Template
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{tmpl.name}</p>
                </div>
                <button
                  type="button"
                  onClick={() => (onOpenBrandingSettings ? onOpenBrandingSettings() : onNavigate('settings'))}
                  className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                >
                  <Settings className="h-3.5 w-3.5" />
                  Branding &amp; Margins
                </button>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">PDF Layout</span>
                <select
                  disabled={savingId === tmpl.id}
                  value={tmpl.layoutKey}
                  onChange={(e) =>
                    handleUpdateTemplate(tmpl, {
                      layoutKey: e.target.value as DocumentTemplate['layoutKey'],
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="classic_ledger">Classic Ledger (Structured A4 Table)</option>
                  <option value="modern_minimal">Modern Minimal (Clean Header Bar)</option>
                  <option value="compact_receipt">Compact Receipt (Tight Spacing)</option>
                </select>
              </label>

              <div className="space-y-2 pt-1 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tmpl.showLogo}
                    disabled={savingId === tmpl.id}
                    onChange={(e) => handleUpdateTemplate(tmpl, { showLogo: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Include Business Logo (PNG/JPEG)</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tmpl.showLetterhead}
                    disabled={savingId === tmpl.id}
                    onChange={(e) => handleUpdateTemplate(tmpl, { showLetterhead: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Include Letterhead Banner (PNG/JPEG)</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tmpl.showStamp}
                    disabled={savingId === tmpl.id}
                    onChange={(e) => handleUpdateTemplate(tmpl, { showStamp: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Include Digital / E-Stamp (Transparent PNG supported)</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tmpl.showSignature}
                    disabled={savingId === tmpl.id}
                    onChange={(e) => handleUpdateTemplate(tmpl, { showSignature: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Include Authorized Signature</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tmpl.headerConfig?.showCountry !== false}
                    disabled={savingId === tmpl.id}
                    onChange={(e) =>
                      handleUpdateTemplate(tmpl, {
                        headerConfig: { ...tmpl.headerConfig, showCountry: e.target.checked },
                      })
                    }
                    className="rounded border-slate-300"
                  />
                  <span>Show Country on Company Letterhead</span>
                </label>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
                <div>
                  <strong>Margins (mm):</strong> T {tmpl.marginTopMm} · R {tmpl.marginRightMm} · B {tmpl.marginBottomMm} · L {tmpl.marginLeftMm}
                </div>
                <div>
                  <strong>Placements:</strong> Stamp ({tmpl.stampPlacement.replace('_', ' ')}) · Signature ({tmpl.signaturePlacement.replace('_', ' ')})
                </div>
                <div>
                  <strong>Letterhead Address:</strong> Country {tmpl.headerConfig?.showCountry !== false ? 'Shown' : 'Hidden'}
                </div>
                {tmpl.headerConfig?.customHeading ? (
                  <div>
                    <strong>Heading:</strong> {tmpl.headerConfig.customHeading}
                  </div>
                ) : null}
                {tmpl.footerConfig?.footerText ? (
                  <div className="truncate">
                    <strong>Footer:</strong> {tmpl.footerConfig.footerText}
                  </div>
                ) : null}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
