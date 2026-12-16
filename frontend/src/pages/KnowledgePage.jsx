import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Badge,
  BookIcon,
  Button,
  DashboardCard,
  Drawer,
  EmptyState,
  ErrorPanel,
  ProgressBar,
  RefreshIcon,
  Skeleton,
  StatusChip,
  UploadIcon,
  formatLabel,
} from '../components/ui.jsx';
import { BarChart, GaugeBar, TimelineChart } from '../components/charts/index.js';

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

function computeExpiryInfo(expiryDate) {
  if (!expiryDate) return { daysLeft: null, pct: 100, tone: 'neutral', label: 'No expiry set' };
  const ms = new Date(expiryDate).getTime() - Date.now();
  const daysLeft = Math.ceil(ms / 86400000);
  if (daysLeft < 0) return { daysLeft, pct: 100, tone: 'destructive', label: `Expired ${Math.abs(daysLeft)}d ago` };
  if (daysLeft <= 45) return { daysLeft, pct: Math.max(15, Math.round((daysLeft / 365) * 100)), tone: 'warning', label: `${daysLeft}d left` };
  return { daysLeft, pct: Math.min(100, Math.round((daysLeft / 365) * 100)), tone: 'success', label: `${daysLeft}d left` };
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
  const versions = useMemo(() => (Array.isArray(versionsRes.data) ? versionsRes.data : []), [versionsRes.data]);

  const categoryCounts = useMemo(() => {
    const map = {};
    docs.forEach((d) => {
      const cat = formatLabel(d.category || 'general');
      map[cat] = (map[cat] || 0) + 1;
    });
    return Object.entries(map).map(([label, value]) => ({ label, value, tone: 'primary' }));
  }, [docs]);

  const expiryTimeline = useMemo(
    () =>
      [...docs]
        .sort((a, b) => String(a.expiry_date || '9999').localeCompare(String(b.expiry_date || '9999')))
        .slice(0, 8)
        .map((d) => {
          const ex = computeExpiryInfo(d.expiry_date);
          return {
            id: d.id,
            title: d.title,
            subtitle: `${formatLabel(d.category)} · v${d.version_number} · ${d.passage_count} passages`,
            dateLabel: d.expiry_date || 'Undated',
            statusLabel: ex.label,
            tone: ex.tone,
          };
        }),
    [docs]
  );

  const versionTimeline = useMemo(
    () =>
      versions.map((v) => ({
        id: v.id,
        title: `v${v.version_number} · ${formatLabel(v.change_type || 'INITIAL')}`,
        subtitle: formatDiffSummary(v.diff_summary) || 'Snapshot indexed',
        dateLabel: v.expiry_date ? `Exp: ${v.expiry_date}` : 'No expiry',
        statusLabel: formatLabel(v.status),
        tone: v.status === 'ACTIVE' ? 'success' : v.status === 'EXPIRED' ? 'destructive' : 'neutral',
      })),
    [versions]
  );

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
      pushToast('Choose a TXT, PDF, DOCX, or CSV file first.', 'error');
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
    <PageFrame
      title="Knowledge Base"
      description={`${docs.length} source documents · Chunked & embedded for evidence retrieval`}
      icon={BookIcon}
      actions={
        <Button variant="secondary" size="sm" onClick={docsRes.refresh} loading={docsRes.validating}>
          <RefreshIcon className="size-3.5" />
          <span>Refresh</span>
        </Button>
      }
    >
      {/* Upload Form */}
      <DashboardCard title="Upload Evidence Document" addon={<UploadIcon className="size-4 text-muted-foreground" />}>
        <form onSubmit={handleUpload} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="kb-file">
                Document (.txt, .pdf, .docx, .csv)
              </label>
              <input
                id="kb-file"
                type="file"
                accept=".txt,.pdf,.docx,.csv"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="block w-full text-xs font-mono text-foreground file:mr-3 file:py-2 file:px-3 file:rounded file:border file:border-border file:bg-secondary file:text-foreground hover:file:bg-accent"
              />
            </div>
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="kb-title">
                Title (optional)
              </label>
              <input
                id="kb-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., SOC 2 Security Policy"
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm text-foreground min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="kb-cat">
                Category
              </label>
              <select
                id="kb-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm font-mono text-foreground min-h-[44px]"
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
              <span className="text-xs font-mono text-warning">
                Note: A document with identical content already exists in this workspace.
              </span>
            ) : (
              <span className="text-xs font-mono text-muted-foreground">
                Uploads are chunked and embedded in the background so the UI stays responsive.
              </span>
            )}
            <Button type="submit" loading={uploading} disabled={!file}>
              Upload Document
            </Button>
          </div>
        </form>
      </DashboardCard>

      {uploadJobId && job && (
        <DashboardCard title={`Indexing Document: ${job.current_label || 'Starting...'}`} addon={<StatusChip status={job.status} />}>
          <ProgressBar value={job.done} total={job.total || 1} rightLabel={`${job.done}/${job.total || 1}`} />
        </DashboardCard>
      )}

      {/* Analytics Row */}
      {docs.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <DashboardCard title="Coverage by Category">
            <BarChart
              data={categoryCounts}
              series={[{ key: 'value', label: 'Documents', tone: 'primary' }]}
              orientation="horizontal"
              ariaLabel="Knowledge base document count by category"
            />
          </DashboardCard>
          <DashboardCard title="Expiry Horizon Timeline">
            <TimelineChart items={expiryTimeline} />
          </DashboardCard>
        </div>
      )}

      {docsRes.error && <ErrorPanel message={docsRes.error} onRetry={docsRes.refresh} />}
      {docsRes.loading && !docs.length && <Skeleton rows={4} variant="grid" />}
      {!docsRes.loading && !docs.length && (
        <EmptyState
          title="No knowledge documents yet"
          description="Upload policy documents, certifications, or runbooks above to ground questionnaire answers."
        />
      )}

      {/* Document Cards Grid */}
      {docs.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {docs.map((doc) => {
            const ex = computeExpiryInfo(doc.expiry_date);
            return (
              <DashboardCard
                key={doc.id}
                title={formatLabel(doc.category)}
                intent={doc.doc_status === 'processing' ? 'warning' : ex.tone === 'destructive' ? 'destructive' : 'default'}
                addon={<Badge variant="secondary">v{doc.version_number}</Badge>}
              >
                <div className="space-y-3 flex flex-col justify-between h-full">
                  <div className="space-y-2">
                    <div className="font-semibold text-sm text-foreground">{doc.title}</div>
                    <div className="text-[11px] font-mono text-muted-foreground truncate">
                      {doc.filename} · {doc.passage_count} passages
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <StatusChip status={doc.doc_status === 'processing' ? 'PROCESSING' : doc.status || 'ACTIVE'} />
                      {doc.injection_warnings > 0 && (
                        <StatusChip status="HIGH" label={`${doc.injection_warnings} Injection Warn`} />
                      )}
                      {doc.duplicate_count > 0 && <StatusChip status="MEDIUM" label="Duplicate" />}
                    </div>
                    <GaugeBar
                      label={`Expiry: ${doc.expiry_date || 'None'}`}
                      value={ex.pct}
                      max={100}
                      tone={ex.tone}
                      rightLabel={ex.label}
                      subtext={`Scope: ${doc.scope_tag || 'Global'}`}
                    />
                  </div>
                  <div className="pt-2 border-t border-border flex justify-end">
                    <Button size="sm" variant="secondary" onClick={() => openInspector(doc)}>
                      Metadata &amp; Versions
                    </Button>
                  </div>
                </div>
              </DashboardCard>
            );
          })}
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
              <div className="text-xs font-mono font-semibold uppercase tracking-wide text-muted-foreground">
                Validity &amp; Scope Metadata
              </div>
              {metaError && (
                <div role="alert" className="text-xs text-destructive bg-destructive/15 border border-destructive rounded p-2.5">
                  {metaError}
                </div>
              )}
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="meta-cat">Category</label>
                <select
                  id="meta-cat"
                  value={metaForm.category}
                  onChange={(e) => setMetaForm((f) => ({ ...f, category: e.target.value }))}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-xs text-foreground"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>{formatLabel(c)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="meta-eff">Effective Date</label>
                <input
                  id="meta-eff"
                  type="date"
                  value={metaForm.effective_date}
                  onChange={(e) => setMetaForm((f) => ({ ...f, effective_date: e.target.value }))}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-xs text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="meta-exp">Expiry Date</label>
                <input
                  id="meta-exp"
                  type="date"
                  value={metaForm.expiry_date}
                  onChange={(e) => setMetaForm((f) => ({ ...f, expiry_date: e.target.value }))}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-xs text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="meta-scope">Scope Tag</label>
                <input
                  id="meta-scope"
                  type="text"
                  value={metaForm.scope_tag}
                  onChange={(e) => setMetaForm((f) => ({ ...f, scope_tag: e.target.value }))}
                  placeholder="e.g. production_eu, global"
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-xs text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="meta-val">Validity Period Note</label>
                <input
                  id="meta-val"
                  type="text"
                  value={metaForm.validity_period}
                  onChange={(e) => setMetaForm((f) => ({ ...f, validity_period: e.target.value }))}
                  placeholder="e.g. Annual"
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-xs text-foreground"
                />
              </div>
              <Button type="submit" size="sm" loading={savingMeta} className="w-full">
                Save Metadata
              </Button>
            </form>

            <div className="space-y-2 border-t border-border pt-4">
              <div className="text-xs font-mono font-semibold uppercase tracking-wide text-muted-foreground">
                Version Timeline
              </div>
              {versionsRes.error && <ErrorPanel message={versionsRes.error} onRetry={versionsRes.refresh} />}
              <TimelineChart items={versionTimeline} loading={versionsRes.loading} emptyTitle="No versions recorded" />
            </div>
          </div>
        )}
      </Drawer>
    </PageFrame>
  );
}

export default KnowledgePage;
