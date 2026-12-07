import { Markdown } from '@emdash/ui/react/components';
import { Button, Dialog } from '@emdash/ui/react/primitives';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { useModalController, useOpenModal } from '@core/manifests/browser/modal-api';
import { useMarkdownLinkOpener } from '@core/primitives/external-links/browser';
import { defineModal } from '@core/primitives/modals/react';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { getProjectAgentClient } from '../api/browser/client';
import type { ReportFile } from '../api/contract';

type ReportModalArgs = { projectAgentId: string; name: string; title: string };

/** One report file of a Project Agent, rendered. The text is read fresh each time it opens. */
export function ReportModal({ projectAgentId, name, title }: ReportModalArgs) {
  const { dismiss } = useModalController('projectAgentReportModal');
  const openLink = useMarkdownLinkOpener();
  const { data, isPending } = useQuery(
    {
      queryKey: ['project-agent', 'report', projectAgentId, name],
      queryFn: async () => (await getProjectAgentClient()).readReport({ projectAgentId, name }),
      staleTime: 0,
      gcTime: 0,
    },
    queryClient
  );

  return (
    <>
      <Dialog.Header>
        <Dialog.Title>{title}</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body className="gap-3 pt-0">
        {data?.path ? (
          <span data-report-path className="font-mono text-xs break-all text-foreground-muted">
            {data.path}
          </span>
        ) : null}
        {isPending ? (
          <span className="text-xs text-foreground-muted">Loading…</span>
        ) : data ? (
          <Markdown content={data.markdown} variant="compact" onOpenLink={openLink} />
        ) : (
          <span className="text-xs text-foreground-muted">This report no longer exists</span>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" onClick={dismiss}>
          Close
        </Button>
      </Dialog.Footer>
    </>
  );
}

export const projectAgentReportModal = defineModal<void>()({
  id: 'projectAgentReportModal',
  component: ReportModal,
  size: 'lg',
});

/** Links to report files; each opens the file. Renders nothing for an empty list. */
export function ReportLinks({
  projectAgentId,
  reports,
  className,
}: {
  projectAgentId: string;
  reports: readonly ReportFile[];
  className?: string;
}) {
  const openReport = useOpenModal('projectAgentReportModal');
  if (reports.length === 0) return null;
  return (
    <ul aria-label="Reports" className={className}>
      {reports.map((report) => (
        <li key={report.name} className="min-w-0">
          <button
            type="button"
            data-report-file={report.name}
            title={report.path ?? undefined}
            className="flex max-w-full items-center gap-1 text-xs text-foreground-muted hover:text-foreground"
            onClick={() =>
              void openReport({ projectAgentId, name: report.name, title: report.title })
            }
          >
            <FileText aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">
              {report.planItemId ? `Report: ${report.title}` : 'Report'}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
