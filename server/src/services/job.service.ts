import { Effect, Exit } from 'effect';
import { squashCause } from 'src/effect';
import { JobName, JobStatus, ManualJobName, QueueCommand, QueueName } from 'src/enum';
import { BadRequestError, JobError, type AppError } from 'src/errors';
import type { JobHandlers } from 'src/jobs/job-handler';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import { AllJobStatusResponse, JobItem, QueueStatusReport } from 'src/types/jobs';
import { asErrorMessage } from 'src/utils/misc';

const asJobItem = (name: ManualJobName): JobItem => {
  switch (name) {
    case ManualJobName.ReparseFailedUploads: {
      return { name: JobName.ActivityParseQueueAll, data: { force: false } };
    }

    case ManualJobName.ReparseAllUploads: {
      return { name: JobName.ActivityParseQueueAll, data: { force: true } };
    }

    case ManualJobName.ReprocessFailedPhotos: {
      return { name: JobName.ActivityImageGenerateQueueAll, data: {} };
    }

    case ManualJobName.MakeMediumPhotos: {
      return { name: JobName.ActivityImageGenerateQueueAll, data: { medium: true } };
    }
  }
};

export class JobService extends BaseService {
  constructor(
    deps: BaseServiceDeps,
    private readonly handlers: JobHandlers = {},
  ) {
    super(deps);
  }

  hasHandler(name: JobName): boolean {
    return Boolean(this.handlers[name]);
  }

  create(name: ManualJobName): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      yield* this.jobRepository.queue(asJobItem(name));
      yield* this.eventRepository.emit('JobUpdated');
    });
  }

  getJobHistory(limit: number, offset = 0) {
    return this.jobRepository.getJobHistory(limit, offset);
  }

  getAllJobStatus(): Effect.Effect<AllJobStatusResponse, AppError> {
    return Effect.gen(this, function* () {
      const queues = Object.values(QueueName);
      const counts = yield* this.jobRepository.getAllJobCounts();

      const statuses = yield* Effect.forEach(
        queues,
        (queue) =>
          Effect.map(
            this.jobRepository.isPaused(queue),
            (paused) => [queue, { jobCounts: counts[queue], queueStatus: { paused } }] as const,
          ),
        { concurrency: 'unbounded' },
      );
      return Object.fromEntries(statuses) as AllJobStatusResponse;
    });
  }

  handleCommand(queue: QueueName, command: QueueCommand): Effect.Effect<QueueStatusReport, AppError> {
    return Effect.gen(this, function* () {
      switch (command) {
        case QueueCommand.Pause: {
          yield* this.jobRepository.pause(queue);
          break;
        }

        case QueueCommand.Resume: {
          yield* this.jobRepository.resume(queue);
          break;
        }

        case QueueCommand.Empty: {
          yield* this.jobRepository.empty(queue);
          break;
        }

        case QueueCommand.ClearFailed: {
          yield* this.jobRepository.clearFailed(queue);
          break;
        }

        default: {
          return yield* Effect.fail(new BadRequestError({ message: `Invalid queue command: ${String(command)}` }));
        }
      }

      const status = yield* this.getJobStatus(queue);
      yield* this.eventRepository.emit('JobUpdated');
      return status;
    });
  }

  private getJobStatus(queue: QueueName): Effect.Effect<QueueStatusReport, AppError> {
    return Effect.gen(this, function* () {
      const jobCounts = yield* this.jobRepository.getJobCounts(queue);
      const paused = yield* this.jobRepository.isPaused(queue);
      return { jobCounts, queueStatus: { paused } };
    });
  }

  execute(item: JobItem, { notify = true }: { notify?: boolean } = {}): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const notifyClients = this.eventRepository.emit('JobUpdated');
      if (notify) {
        yield* notifyClients;
      }
      const startedAt = Date.now();
      const handler = this.handlers[item.name];
      const execute = Effect.suspend(() =>
        handler
          ? handler(item.data as never)
          : Effect.fail(new JobError({ message: `No handler registered for job ${item.name}` })),
      ).pipe(
        Effect.tapErrorCause((cause) =>
          Effect.sync(() =>
            this.logger.error(
              `Job ${item.name} threw after ${Date.now() - startedAt}ms: ${asErrorMessage(squashCause(cause))}`,
            ),
          ),
        ),
      );
      const result = yield* Effect.exit(execute);
      if (notify) {
        yield* notifyClients;
      }
      if (Exit.isFailure(result)) {
        return yield* result;
      }
      const status = result.value;
      const duration = Date.now() - startedAt;
      if (status === JobStatus.Failed) {
        this.logger.warn(`Job ${item.name} failed after ${duration}ms and will not be retried`);
      } else {
        this.logger.debug(`Job ${item.name} ${status} in ${duration}ms`);
      }
      return status;
    });
  }
}
