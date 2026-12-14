import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';
import {
  Button,
  Drawer,
  EmptyState,
  ErrorPanel,
  ProgressBar,
  Skeleton,
  StatusChip,
  formatLabel,
} from '../components/ui.jsx';

const CATEGORIES = ['security', 'privacy', 'infrastructure', 'compliance', 'sla', 'general'];

function formatDiffSummary(diff) {
  if (!diff) return '';
  if (typeof diff === 'string') return diff.trim();
  if (typeof diff !== 'object') return String(diff);
  const entries = Object.entries(diff).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (!entries.length) return '';
  if (typeof diff.summary === 'string' && diff.summary.trim()) return diff.summary.trim();
  return entries
    .map(([k, v]) => `${formatLabel(k)}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

export function KnowledgePage({ pushToast }) {
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('security');
  const [uploading, setUploading] = useState(false);
  const [uploadJobId, setUploadJobId] = useState('');
  const [dupWarning, setDupWarning] = useState(false);

  const [selectedDoc, setSelectedDoc] = useState(null);
  const [metaForm, setMetaForm] = useState({
    effective_date: '',
    expiry_date: '',
    validity_period: '',
    scope_tag: '',
    category: 'security',
  });
  const [metaError, setMetaError] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const docsRes = useResource(
    'documents',
    (signal) => apiRequest('/api/documents', { signal }),
    { pollMs: uploadJobId ? 2500 : 0 }
  );

  const jobRes = useResource(
    uploadJobId ? `job:${uploadJobId}` : null,
    (signal) => apiRequest(`/api/jobs/${uploadJobId}`, { signal }),
    { enabled: Boolean(uploadJobId), pollMs: 1500 }
  );

  const versionsRes = useResource(
    selectedDoc ? `doc-versions:${selectedDoc.id}` : null,
    (signal) => apiRequest(`/api/documents/${selectedDoc.id}/versions`, { signal }),
    { enabled: Boolean(selectedDoc) }
  );

  const docs = useMemo(() => (Array.isArray(docsRes.data) ? docsRes.data : []), [docsRes.data]);
  const versions = useMemo(
    () => (Array.isArray(versionsRes.data) ? versionsRes.data : []),
    [versionsRes.data]
  );

  // Stop polling once job completes or fails
  const job = jobRes.data;
  useEffect(() => {
    if (!uploadJobId || !job) return;
    if (job.status === 'done' || job.status === 'failed') {
      if (job.status === 'done') {
        pushToast(`Processed "${job.current_label || 'document'}" into knowledge passages.`, 'success');
      } else {
        pushToast(job.error || 'Document processing failed.', 'error');
      }
      setUploadJobId('');
      docsRes.refresh();
    }
  }, [uploadJobId, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleUpload(e) {
    e.preventDefault();
    if (!file) {
      pushToast('Choose a Markdown, TXT, or PDF file first.', 'error');
      return;
    }
    setUploading(true);
    setDupWarning(false);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('category', category);
      if (title.trim()) fd.append('title', title.trim());
      const res = await apiRequest('/api/documents', { method: 'POST', body: fd, isForm: true });
      setFile(null);
      setTitle('');
      if (res.duplicate_warning) setDupWarning(true);
      if (res.job_id) {
        setUploadJobId(res.job_id);
        pushToast(`Queued "${res.title}" for chunking & embedding.`, 'info');
      }
      docsRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  }

  function openInspector(doc) {
    setSelectedDoc(doc);
    setMetaError('');
    setMetaForm({
      effective_date: doc.effective_date || '',
      expiry_date: doc.expiry_date || '',
      validity_period: doc.validity_period || '',
      scope_tag: doc.scope_tag || '',
      category: doc.category || 'security',
    });
  }

  async function saveMetadata(e) {
    e.preventDefault();
    setMetaError('');
    if (metaForm.effective_date && metaForm.expiry_date && metaForm.expiry_date < metaForm.effective_date) {
      setMetaError('Expiry date cannot be earlier than effective date.');
      return;
    }
    setSavingMeta(true);
    try {
      await apiRequest(`/api/documents/${selectedDoc.id}/metadata`, {
        method: 'PATCH',
        body: {
          effective_date: metaForm.effective_date || null,
          expiry_date: metaForm.expiry_date || null,
          validity_period: metaForm.validity_period || null,
          scope_tag: metaForm.scope_tag || null,
          category: metaForm.category || 'security',
        },
      });
      pushToast('Document metadata updated.', 'success');
      docsRes.refresh();
      versionsRes.refresh();
    } catch (err) {
      setMetaError(err.message || 'Could not update metadata.');
    } finally {
      setSavingMeta(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Knowledge Base</h1>
          <p className="text-xs text-slate-400">
            Upload policy documents, monitor background indexing, inspect versions, and manage validity dates.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={docsRes.refresh} loading={docsRes.validating}>
          Refresh
        </Button>
      </div>

      {/* Upload Form */}
      <form
        onSubmit={handleUpload}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4"
      >
        <div className="text-sm font-medium text-white">Upload Evidence Document</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="kb-file">
              Document (.txt, .pdf, .docx, .csv)
            </label>
            <input
              id="kb-file"
              type="file"
              accept=".txt,.pdf,.docx,.csv"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-100 hover:file:bg-slate-700"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="kb-title">
              Title (optional)
            </label>
            <input
              id="kb-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., SOC 2 Security Policy"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1" htmlFor="kb-cat">
              Category
            </label>
            <select
              id="kb-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white min-h-[44px]"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {formatLabel(c)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {dupWarning ? (
            <span className="text-xs text-amber-300">
              Note: A document with identical content already exists in this workspace.
            </span>
          ) : (
            <span className="text-xs text-slate-500">
              Uploads are chunked and embedded in the background so the UI stays responsive.
            </span>
          )}
          <Button type="submit" loading={uploading} disabled={!file}>
            Upload Document
          </Button>
        </div>
      </form>

      {/* Active processing progress */}
      {uploadJobId && job && (
        <div className="bg-slate-900 border border-blue-800/70 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-blue-200">
              Indexing document: {job.current_label || 'Starting...'}
            </span>
            <StatusChip status={job.status} />
          </div>
          <ProgressBar value={job.done} total={job.total || 1} rightLabel={`${job.done}/${job.total || 1}`} />
        </div>
      )}

      {docsRes.error && <ErrorPanel message={docsRes.error} onRetry={docsRes.refresh} />}
      {docsRes.loading && !docs.length && <Skeleton rows={4} />}

      {!docsRes.loading && !docs.length && (
        <EmptyState
          title="No knowledge documents yet"
          description="Upload policy documents, certifications, or runbooks above to ground questionnaire answers."
        />
      )}

      {/* Mobile cards */}
      {docs.length > 0 && (
        <div className="space-y-3 md:hidden">
          {docs.map((doc) => (
            <div key={doc.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">{doc.title}</div>
                  <div className="text-xs text-slate-400">
                    {formatLabel(doc.category)} · v{doc.version_number} · {doc.passage_count} passages
                  </div>
                </div>
                <StatusChip status={doc.doc_status === 'processing' ? 'PROCESSING' : doc.status || 'ACTIVE'} />
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-slate-400">
                <span>Effective: {doc.effective_date || '—'}</span>
                <span>Expiry: {doc.expiry_date || '—'}</span>
                {doc.scope_tag && <span>Scope: {doc.scope_tag}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {doc.injection_warnings > 0 && (
                  <StatusChip status="HIGH" label={`${doc.injection_warnings} Injection Warn`} />
                )}
                <Button size="sm" variant="secondary" onClick={() => openInspector(doc)}>
                  Inspect & Metadata
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Desktop table */}
      {docs.length > 0 && (
        <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-950/70 text-xs uppercase text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">Document</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Version</th>
                <th className="px-4 py-3">Passages</th>
                <th className="px-4 py-3">Expiry / Scope</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {docs.map((doc) => (
                <tr key={doc.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{doc.title}</div>
                    <div className="text-xs text-slate-400">
                      {formatLabel(doc.category)} · {doc.filename}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <StatusChip status={doc.doc_status === 'processing' ? 'PROCESSING' : doc.status || 'ACTIVE'} />
                      {doc.injection_warnings > 0 && (
                        <StatusChip status="HIGH" label={`${doc.injection_warnings} Injection`} />
                      )}
                      {doc.duplicate_count > 0 && <StatusChip status="MEDIUM" label="Duplicate" />}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-300">v{doc.version_number}</td>
                  <td className="px-4 py-3 text-slate-300">{doc.passage_count}</td>
                  <td className="px-4 py-3 text-xs text-slate-400">
                    <div>Exp: {doc.expiry_date || 'None'}</div>
                    <div>Scope: {doc.scope_tag || 'Global'}</div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button size="sm" variant="secondary" onClick={() => openInspector(doc)}>
                      Metadata & Versions
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Inspector & Metadata Drawer */}
      <Drawer
        open={Boolean(selectedDoc)}
        onClose={() => setSelectedDoc(null)}
        title={selectedDoc ? selectedDoc.title : 'Document'}
        side="right"
      >
        {selectedDoc && (
          <div className="space-y-6">
            <form onSubmit={saveMetadata} className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Validity & Scope Metadata
              </div>
              {metaError && (
                <div role="alert" className="text-xs text-red-200 bg-red-950/70 border border-red-800 rounded-lg p-2.5">
                  {metaError}
                </div>
              )}
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="meta-cat">
                  Category
                </label>
                <select
                  id="meta-cat"
                  value={metaForm.category}
                  onChange={(e) => setMetaForm((f) => ({ ...f, category: e.target.value }))}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {formatLabel(c)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="meta-eff">
                  Effective Date (YYYY-MM-DD)
                </label>
                <input
                  id="meta-eff"
                  type="date"
                  value={metaForm.effective_date}
                  onChange={(e) => setMetaForm((f) => ({ ...f, effective_date: e.target.value }))}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="meta-exp">
                  Expiry Date (YYYY-MM-DD)
                </label>
                <input
                  id="meta-exp"
                  type="date"
                  value={metaForm.expiry_date}
                  onChange={(e) => setMetaForm((f) => ({ ...f, expiry_date: e.target.value }))}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="meta-scope">
                  Scope Tag
                </label>
                <input
                  id="meta-scope"
                  type="text"
                  value={metaForm.scope_tag}
                  onChange={(e) => setMetaForm((f) => ({ ...f, scope_tag: e.target.value }))}
                  placeholder="e.g. production_eu, global"
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1" htmlFor="meta-val">
                  Validity Period Note
                </label>
                <input
                  id="meta-val"
                  type="text"
                  value={metaForm.validity_period}
                  onChange={(e) => setMetaForm((f) => ({ ...f, validity_period: e.target.value }))}
                  placeholder="e.g. Annual"
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <Button type="submit" size="sm" loading={savingMeta} className="w-full">
                Save Metadata
              </Button>
            </form>

            <div className="space-y-2 border-t border-slate-800 pt-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Version History
              </div>
              {versionsRes.error && <ErrorPanel message={versionsRes.error} onRetry={versionsRes.refresh} />}
              {versionsRes.loading && <Skeleton rows={2} />}
              {versions.map((v) => {
                const diffText = formatDiffSummary(v.diff_summary);
                return (
                  <div key={v.id} className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">v{v.version_number}</span>
                      <StatusChip status={v.status} />
                    </div>
                    <div className="text-slate-400">
                      {formatLabel(v.change_type || 'INITIAL')} · Exp: {v.expiry_date || '—'}
                    </div>
                    {diffText && <div className="text-slate-300 pt-1 break-words">{diffText}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
