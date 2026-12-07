import type {
  Finding,
  FindingOutcome,
  PlanItem,
  PlanItemStatus,
  Worker,
  WorkerRole,
} from '@core/primitives/project-agent/api/types';

/** One markdown file of a Project Agent's reports. */
export type ReportDoc = {
  /** File name inside the agent's reports folder; letters, digits and dashes only. */
  name: string;
  title: string;
  /** The task item the file belongs to, or null for a worker outside every item. */
  planItemId: string | null;
  workerId: string | null;
  reportCount: number;
  markdown: string;
};

const STATUS: Record<PlanItemStatus, string> = {
  planned: 'Planned',
  'in-progress': 'In progress',
  'in-review': 'In review',
  done: 'Done',
  blocked: 'Blocked',
  dropped: 'Dropped',
};

const OUTCOME: Record<FindingOutcome, string> = {
  done: 'Done',
  blocked: 'Blocked',
  failed: 'Failed',
  'needs-decision': 'Needs decision',
};

const ROLE: Record<WorkerRole, string> = {
  implementer: 'Implementer',
  reviewer: 'Reviewer',
  investigator: 'Investigator',
  custom: 'Custom',
};

function slug(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return cleaned || 'untitled';
}

function fileName(kind: 'task' | 'worker', title: string, id: string): string {
  return `${kind}-${slug(title)}-${slug(id.slice(0, 8))}.md`;
}

function code(text: string): string {
  return `\`${text.replaceAll('`', "'")}\``;
}

function when(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

function reportSection(worker: Worker, finding: Finding, title: string): string {
  const lines = [
    `## ${title}`,
    '',
    `*${ROLE[worker.role] ?? worker.role} · ${OUTCOME[finding.outcome]} · ${when(finding.createdAt)}*` +
      (finding.source === 'captured' ? ' · captured from its last message' : ''),
    '',
    finding.summary.trim(),
  ];
  if (finding.evidence.length > 0) {
    lines.push('', '### Evidence', '');
    for (const evidence of finding.evidence) {
      lines.push(`- ${evidence.claim} (${code(evidence.source)})`);
    }
  }
  if (finding.openQuestions.length > 0) {
    lines.push('', '### Open questions', '');
    for (const question of finding.openQuestions) lines.push(`- ${question}`);
  }
  const { branch, commits = [], files = [] } = finding.artifacts;
  if (branch || commits.length > 0 || files.length > 0) {
    lines.push('', '### Changes', '');
    if (branch) lines.push(`- Branch ${code(branch)}`);
    if (commits.length > 0) lines.push(`- Commits ${commits.map(code).join(', ')}`);
    for (const file of files) lines.push(`- ${code(file)}`);
  }
  return lines.join('\n');
}

/**
 * The report files of one Project Agent: a file per task item holding what its workers
 * reported, and a file per reporting worker that belongs to no item. The text of a report is
 * what the worker wrote and goes in as it is; it is only ever rendered through the sanitising
 * markdown component.
 */
export function buildReports(input: {
  plan: readonly PlanItem[];
  workers: readonly Worker[];
  findings: ReadonlyMap<string, readonly Finding[]>;
}): ReportDoc[] {
  const workers = new Map(input.workers.map((worker) => [worker.id, worker]));
  const inPlan = new Set<string>();
  const docs: ReportDoc[] = [];

  for (const item of [...input.plan].sort((a, b) => a.position - b.position)) {
    const sections: string[] = [];
    for (const workerId of item.workerIds) {
      inPlan.add(workerId);
      const worker = workers.get(workerId);
      if (!worker) continue;
      for (const finding of input.findings.get(workerId) ?? []) {
        sections.push(reportSection(worker, finding, worker.title));
      }
    }
    const head = [`# ${item.title}`, '', `**Status:** ${STATUS[item.status]}`];
    if (item.detail.trim()) head.push('', item.detail.trim());
    if (item.note?.trim()) head.push('', `**Note:** ${item.note.trim()}`);
    docs.push({
      name: fileName('task', item.title, item.id),
      title: item.title,
      planItemId: item.id,
      workerId: null,
      reportCount: sections.length,
      markdown:
        [head.join('\n'), ...(sections.length > 0 ? sections : ['No reports yet.'])].join('\n\n') +
        '\n',
    });
  }

  for (const worker of input.workers) {
    if (inPlan.has(worker.id)) continue;
    const findings = input.findings.get(worker.id) ?? [];
    if (findings.length === 0) continue;
    docs.push({
      name: fileName('worker', worker.title, worker.id),
      title: worker.title,
      planItemId: null,
      workerId: worker.id,
      reportCount: findings.length,
      markdown:
        [
          `# ${worker.title}`,
          ...findings.map((finding) => reportSection(worker, finding, 'Report')),
        ].join('\n\n') + '\n',
    });
  }
  return docs;
}
