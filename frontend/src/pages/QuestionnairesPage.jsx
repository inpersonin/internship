import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';
import { PageFrame } from '../components/Layout.jsx';
import {
  Badge,
  Button,
  ClipboardListIcon,
  DashboardCard,
  EmptyState,
  ErrorPanel,
  ProgressBar,
  RefreshIcon,
  Skeleton,
  StatusChip,
  UploadIcon,
} from '../components/ui.jsx';
import { RingProgress, SegmentedBar } from '../components/charts/index.js';

function formatEta(job) {
  if (!job || !job.done || job.done <= 0 || !job.total || job.done >= job.total || !job.started_at) {
    return null;
  }
  const elapsedSec = Math.max(1, (Date.now() - new Date(job.started_at).getTime()) / 1000);
  const perItem = elapsedSec / job.done;
  const remSec = Math.round(perItem * (job.total - job.done));
  if (remSec < 60) return `~${remSec}s left`;
  const mins = Math.floor(remSec / 60);
  const secs = remSec % 60;
  return `~${mins}m ${secs}s left`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function QuestionnairesPage({ pushToast }) {
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [uploading, setUploading] = useState(false);

  const [selectedId, setSelectedId] = useState('');
  const [detailMode, setDetailMode] = useState('concise');
  const [startingJob, setStartingJob] = useState(false);
  const [jobActionBusy, setJobActionBusy] = useState(false);
  const [exportingType, setExportingType] = useState('');
  const [watchedJobId, setWatchedJobId] = useState('');

  const qRes = useResource('questionnaires', (signal) => apiRequest('/api/questionnaires', { signal }));

  const jobsRes = useResource(
    'jobs:recent',
    (signal) => apiRequest('/api/jobs?active=false&limit=10', { signal }),
    { pollMs: 4000 }
  );

  const activeJobs = useMemo(
    () => (Array.isArray(jobsRes.data) ? jobsRes.data : []).filter((j) => j.kind === 'run_questionnaire'),
    [jobsRes.data]
  );

  const runningJob = useMemo(
    () =>
      activeJobs.find((j) => j.status === 'queued' || j.status === 'running') ||
      activeJobs.find((j) => j.id === watchedJobId) ||
      activeJobs[0] ||
      null,
    [activeJobs, watchedJobId]
  );

  const isJobLive = runningJob && (runningJob.status === 'queued' || runningJob.status === 'running');

  const liveJobRes = useResource(
    runningJob?.id ? `job:${runningJob.id}` : null,
    (signal) => apiRequest(`/api/jobs/${runningJob.id}`, { signal }),
    { enabled: Boolean(runningJob?.id && isJobLive), pollMs: 1500 }
  );

  const displayJob = liveJobRes.data || runningJob;

  useEffect(() => {
    if (
      displayJob &&
      (displayJob.status === 'done' || displayJob.status === 'failed' || displayJob.status === 'cancelled') &&
      watchedJobId === displayJob.id
    ) {
      qRes.refresh();
      jobsRes.refresh();
      setWatchedJobId('');
    }
  }, [displayJob?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const questionnaires = useMemo(() => (Array.isArray(qRes.data) ? qRes.data : []), [qRes.data]);
  const selectedQ = useMemo(
    () => questionnaires.find((q) => q.id === selectedId) || questionnaires[0] || null,
    [questionnaires, selectedId]
  );

  async function handleUpload(e) {
    e.preventDefault();
    if (!file) {
      pushToast('Select a questionnaire (.xlsx, .csv) first.', 'error');
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (title.trim()) fd.append('title', title.trim());
      const res = await apiRequest('/api/questionnaires', { method: 'POST', body: fd, isForm: true });
      setFile(null);
      setTitle('');
      setSelectedId(res.questionnaire_doc_id);
      pushToast(`Uploaded "${res.title}" (${res.questions_parsed} questions parsed).`, 'success');
      qRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  }

  async function startRun() {
    if (!selectedQ) return;
    setStartingJob(true);
    try {
      const res = await apiRequest(
        `/api/questionnaires/${selectedQ.id}/run?detail_mode=${detailMode}`,
        { method: 'POST' }
      );
      setWatchedJobId(res.job_id);
      pushToast(`Verification job queued (${res.total} questions).`, 'info');
      jobsRes.refresh();
    } catch (err) {
      pushToast(err.message || 'Could not start job.', 'error');
    } finally {
      setStartingJob(false);
    }
  }

  async function jobAction(action) {
    if (!displayJob) return;
    setJobActionBusy(true);
    try {
      const res = await apiRequest(`/api/jobs/${displayJob.id}/${action}`, { method: 'POST' });
      setWatchedJobId(res.job_id || displayJob.id);
      pushToast(`Job ${action} requested.`, 'info');
      jobsRes.refresh();
    } catch (err) {
      pushToast(err.message || `Failed to ${action} job.`, 'error');
    } finally {
      setJobActionBusy(false);
    }
  }

  async function exportFile(kind) {
    if (!selectedQ) return;
    setExportingType(kind);
    try {
      if (kind === 'excel') {
        const blob = await apiRequest(`/api/questionnaires/${selectedQ.id}/export/excel`, { method: 'POST' });
        downloadBlob(blob, `${selectedQ.title.replace(/[^a-z0-9-_]+/gi, '_')}_approved.xlsx`);
        pushToast('Exported approved answers Excel workbook.', 'success');
      } else {
        const blob = await apiRequest(`/api/questionnaires/${selectedQ.id}/export/audit-report`);
        downloadBlob(blob, `${selectedQ.title.replace(/[^a-z0-9-_]+/gi, '_')}_audit.csv`);
        pushToast('Exported CSV audit lineage report.', 'success');
      }
    } catch (err) {
      pushToast(err.message || 'Export failed.', 'error');
    } finally {
      setExportingType('');
    }
  }

  const topBand = (
    <>
      {/* Upload Form */}
      <DashboardCard title="Upload Questionnaire" intent="default" addon={<UploadIcon className="size-4 text-muted-foreground" />}>
        <form onSubmit={handleUpload} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="q-file">
                File (.xlsx, .csv)
              </label>
              <input
                id="q-file"
                type="file"
                accept=".xlsx,.csv"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="block w-full text-xs font-mono text-foreground file:mr-3 file:py-2 file:px-3 file:rounded file:border file:border-border file:bg-secondary file:text-foreground hover:file:bg-accent"
              />
            </div>
            <div>
              <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="q-title">
                Title (optional)
              </label>
              <input
                id="q-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Enterprise Security RFP"
                className="w-full rounded bg-muted border border-border px-3 py-2 text-sm text-foreground min-h-[44px]"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button type="submit" loading={uploading} disabled={!file}>
              Upload Questionnaire
            </Button>
          </div>
        </form>
      </DashboardCard>

      {/* Active / Latest Job Progress Panel */}
      {displayJob && (
        <DashboardCard
          title="Verification Job"
          intent={displayJob.status === 'failed' ? 'destructive' : displayJob.status === 'done' ? 'success' : 'default'}
          addon={
            <div className="flex items-center gap-2">
              {displayJob.failed > 0 && <Badge variant="destructive">{displayJob.failed} failed</Badge>}
              <StatusChip status={displayJob.status} />
            </div>
          }
        >
          <div className="space-y-3">
            <div className="text-xs font-mono text-muted-foreground">
              {displayJob.current_label || 'Waiting for worker...'}
            </div>
            <ProgressBar
              value={displayJob.done}
              total={displayJob.total || 1}
              label={`${displayJob.done} of ${displayJob.total} questions processed`}
              rightLabel={formatEta(displayJob) || `${displayJob.done}/${displayJob.total}`}
              tone={displayJob.status === 'done' ? 'success' : displayJob.status === 'failed' ? 'destructive' : 'primary'}
            />
            {displayJob.error && (
              <div className="text-xs text-destructive bg-destructive/15 border border-destructive/50 rounded p-2.5">
                {displayJob.error}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {(displayJob.status === 'queued' || displayJob.status === 'running') && (
                <Button size="sm" variant="danger" loading={jobActionBusy} onClick={() => jobAction('cancel')}>
                  Cancel Run
                </Button>
              )}
              {(displayJob.status === 'cancelled' || displayJob.status === 'failed') &&
                displayJob.done < displayJob.total && (
                  <Button size="sm" variant="secondary" loading={jobActionBusy} onClick={() => jobAction('resume')}>
                    Resume Remaining
                  </Button>
                )}
              {displayJob.failed > 0 && displayJob.status !== 'running' && (
                <Button size="sm" variant="warning" loading={jobActionBusy} onClick={() => jobAction('retry-failed')}>
                  Retry Failed ({displayJob.failed})
                </Button>
              )}
            </div>
          </div>
        </DashboardCard>
      )}

      {qRes.error && <ErrorPanel message={qRes.error} onRetry={qRes.refresh} />}
      {qRes.loading && !questionnaires.length && <Skeleton rows={3} variant="grid" />}
      {!qRes.loading && !questionnaires.length && (
        <EmptyState
          title="No questionnaires uploaded yet"
          description="Upload a security questionnaire above to parse questions and launch verification."
        />
      )}

      {/* Questionnaire Cards Grid */}
      {questionnaires.length > 0 && (
        <div className={`grid grid-cols-1 gap-4 ${questionnaires.length > 1 ? 'md:grid-cols-2' : ''}`}>
          {questionnaires.map((q) => {
            const isSel = selectedQ?.id === q.id;
            const inRev = Number(q.needs_review_count || 0) + Number(q.drafted_count || 0);
            return (
              <div
                key={q.id}
                onClick={() => setSelectedId(q.id)}
                className={`rounded-lg p-1.5 bg-pop ring-2 transition-colors cursor-pointer ${
                  isSel ? 'ring-primary' : 'ring-border hover:ring-foreground/30'
                }`}
              >
                <div className="rounded bg-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-sm text-foreground truncate">{q.title}</div>
                      <div className="text-[11px] font-mono text-muted-foreground truncate">
                        {q.filename} · {q.total_questions} questions
                      </div>
                    </div>
                    <RingProgress
                      value={q.approved_count || 0}
                      total={Math.max(1, q.total_questions || 1)}
                      size={56}
                      strokeWidth={6}
                      tone="success"
                      centerLabel={`${q.approved_count || 0}/${q.total_questions || 0}`}
                      ariaLabel={`${q.title} completion progress`}
                    />
                  </div>
                  <SegmentedBar
                    ariaLabel={`${q.title} status distribution`}
                    segments={[
                      { label: 'Approved', value: q.approved_count || 0, tone: 'success' },
                      { label: 'In Review', value: inRev, tone: 'warning' },
                      { label: 'Insufficient', value: q.insufficient_count || 0, tone: 'destructive' },
                      { label: 'Rejected', value: q.rejected_count || 0, tone: 'critical' },
                    ]}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <PageFrame
      title="Questionnaires"
      description="Upload security questionnaires, run parallel verification jobs, and export workbooks"
      icon={ClipboardListIcon}
      topBand={topBand}
      actions={
        <Button variant="secondary" size="sm" onClick={qRes.refresh} loading={qRes.validating}>
          <RefreshIcon className="size-3.5" />
          <span>Refresh</span>
        </Button>
      }
    >
      {/* Selected Questionnaire Workspace Controls (Full Width Below Top Band) */}
      {selectedQ && (
        <DashboardCard title={`Run & Export: ${selectedQ.title}`} intent="default">
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="sel-q">
                  Active Questionnaire
                </label>
                <select
                  id="sel-q"
                  value={selectedQ.id}
                  onChange={(e) => setSelectedId(e.target.value)}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-sm font-mono text-foreground min-h-[44px]"
                >
                  {questionnaires.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.title} ({q.total_questions} Qs · {q.approved_count} approved)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-mono text-muted-foreground mb-1" htmlFor="detail-mode">
                  Answer Detail Mode
                </label>
                <select
                  id="detail-mode"
                  value={detailMode}
                  onChange={(e) => setDetailMode(e.target.value)}
                  className="w-full rounded bg-muted border border-border px-3 py-2 text-sm font-mono text-foreground min-h-[44px]"
                >
                  <option value="concise">Concise (1-2 grounded sentences)</option>
                  <option value="detailed">Detailed (Full grounded controls)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button loading={startingJob} disabled={Boolean(isJobLive)} onClick={startRun}>
                {isJobLive ? 'Verification Running...' : 'Run Verification'}
              </Button>
              <a
                href="#/review"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-sm rounded-md font-mono font-medium inline-flex items-center justify-center gap-2 transition-colors bg-secondary hover:bg-secondary/80 text-foreground border border-border"
              >
                Open Review Queue
              </a>
              <Button
                variant="success"
                loading={exportingType === 'excel'}
                disabled={
                  selectedQ.approved_count === 0 ||
                  !(selectedQ.filename || '').toLowerCase().endsWith('.xlsx')
                }
                onClick={() => exportFile('excel')}
              >
                Export Approved Excel
              </Button>
              <Button
                variant="secondary"
                loading={exportingType === 'csv'}
                disabled={selectedQ.total_questions === 0}
                onClick={() => exportFile('csv')}
              >
                Export Audit CSV
              </Button>
            </div>

            {selectedQ.approved_count === 0 && (
              <div className="text-xs font-mono text-warning bg-warning/10 border border-warning/50 rounded px-3 py-2">
                Excel export unlocks once at least one answer is approved in the Review Queue.
              </div>
            )}
            {selectedQ.approved_count > 0 && !(selectedQ.filename || '').toLowerCase().endsWith('.xlsx') && (
              <div className="text-xs font-mono text-muted-foreground bg-accent border border-border rounded px-3 py-2">
                Excel export is only supported for original `.xlsx` questionnaires; use Export Audit CSV above.
              </div>
            )}
          </div>
        </DashboardCard>
      )}
    </PageFrame>
  );
}

export default QuestionnairesPage;
