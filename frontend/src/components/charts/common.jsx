import React, { useState } from 'react';
import { EmptyState, Skeleton } from '../ui/Primitives.jsx';

export const SEMANTIC_COLORS = {
  primary: 'var(--color-primary)',
  success: 'var(--color-success)',
  warning: 'var(--color-warning)',
  destructive: 'var(--color-destructive)',
  critical: 'var(--color-critical)',
  attested: 'var(--color-attested)',
  neutral: 'var(--color-muted-foreground)',
  chart1: 'var(--color-chart-1)',
  chart2: 'var(--color-chart-2)',
  chart3: 'var(--color-chart-3)',
  chart4: 'var(--color-chart-4)',
  chart5: 'var(--color-chart-5)',
};

export function resolveToneColor(tone) {
  return SEMANTIC_COLORS[tone] || tone || SEMANTIC_COLORS.primary;
}

/**
 * Shared accessible chart container: handles loading, empty state, and optional
 * "View as table" toggle so every visualization has an exact numeric fallback.
 */
export function ChartContainer({
  loading = false,
  isEmpty = false,
  emptyTitle = 'No data recorded yet',
  emptyDescription = 'Run verification or create records to populate this chart.',
  tableHeaders = [],
  tableRows = [],
  children,
}) {
  const [asTable, setAsTable] = useState(false);

  if (loading) {
    return <Skeleton rows={2} />;
  }
  if (isEmpty) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const canToggleTable = tableHeaders.length > 0 && tableRows.length > 0;

  return (
    <div className="space-y-2">
      {canToggleTable && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setAsTable((v) => !v)}
            className="text-[11px] font-mono text-muted-foreground hover:text-foreground underline-offset-2 hover:underline cursor-pointer px-1.5 py-0.5 rounded"
          >
            {asTable ? 'View chart' : 'View as table'}
          </button>
        </div>
      )}
      {asTable && canToggleTable ? (
        <div className="overflow-x-auto rounded border border-border bg-background/60">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-border bg-accent text-muted-foreground uppercase">
              <tr>
                {tableHeaders.map((h, i) => (
                  <th key={i} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tableRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-1.5 text-foreground/90">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </div>
  );
}
