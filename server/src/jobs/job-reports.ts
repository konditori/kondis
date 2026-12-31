import { JobStatus } from 'src/enum';
import type { JobCounts, JobHistoryEntry, JobHistoryStatus } from 'src/types/jobs';

export const NO_JOBS: Readonly<JobCounts> = { active: 0, queued: 0, deferred: 0, ready: 0, failed: 0, total: 0 };

export const withReadyCount = <T extends Omit<JobCounts, 'ready'>>(counts: T): T & JobCounts => ({
  ...counts,
  ready: Math.max(counts.queued - counts.deferred, 0),
});

type JobRow = {
  id: string;
  state: string;
  retry_count: number;
  created_on: Date;
  started_on: Date | null;
  completed_on: Date | null;
  output: unknown;
};

const historyStatus = (state: string, output: Record<string, unknown>): JobHistoryStatus => {
  switch (state) {
    case 'failed':
    case 'dead': {
      return 'failed';
    }
    case 'active': {
      return 'running';
    }
    case 'created':
    case 'retry': {
      return 'queued';
    }
  }
  const status = output.status ?? output.value;
  return status === JobStatus.Skipped ? 'skipped' : status === JobStatus.Failed ? 'failed' : 'succeeded';
};

export const toJobHistoryEntry = (
  row: JobRow,
  job: Pick<JobHistoryEntry, 'name' | 'activityId' | 'queue'>,
): JobHistoryEntry => {
  const output = row.output && typeof row.output === 'object' ? (row.output as Record<string, unknown>) : {};
  const nested = output.value && typeof output.value === 'object' ? output.value : undefined;
  const nestedMessage = nested && 'message' in nested && typeof nested.message === 'string' ? nested.message : null;
  return {
    id: row.id,
    ...job,
    status: historyStatus(row.state, output),
    createdAt: row.created_on.toISOString(),
    startedAt: row.started_on?.toISOString() ?? null,
    finishedAt: row.completed_on?.toISOString() ?? null,
    durationMs:
      row.started_on && row.completed_on ? Math.max(0, row.completed_on.getTime() - row.started_on.getTime()) : null,
    attempt: row.retry_count + 1,
    error: typeof output.message === 'string' ? output.message : nestedMessage,
  };
};
