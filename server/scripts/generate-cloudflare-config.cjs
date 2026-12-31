const { delimiter, resolve } = require('node:path');
const Module = require('node:module');

// The server TypeScript sources use the `src/*` tsconfig path alias. This
// script is loaded directly by Node, outside of the TypeScript toolchain, so
// expose the server root to CommonJS resolution before loading the sources.
process.env.NODE_PATH = [resolve(__dirname, '..'), process.env.NODE_PATH].filter(Boolean).join(delimiter);
Module._initPaths();
require('@swc-node/register');
const { flattenDiagnosticMessageText, parseConfigFileTextToJson } = require('typescript');

const { CLOUD_JOB_CONSUMER, CRON_JOBS, JOB_CONCURRENCY, JOB_RETRY_DELAY_SECONDS, JOB_RETRY_LIMIT } = require(
  resolve(__dirname, '../src/jobs/job-semantics.ts'),
);

const queueBinding = (queue) => `${queue.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}_QUEUE`;

const queueName = (prefix, queue) => `${prefix}-${queue.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

const parseJsonc = (source) => {
  const { config, error } = parseConfigFileTextToJson('wrangler.jsonc', source);
  if (error) {
    throw new Error(flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  return config;
};

const generateCloudflareConfig = ({ baseConfig, environment, hyperdriveId, nodeProcessorEnabled = false }) => {
  const prefix = `${baseConfig.name}-${environment}`;

  const queues = Object.entries(JOB_CONCURRENCY).map(([queue, concurrency]) => {
    const name = queueName(prefix, queue);
    const deadLetterQueue = `${name}-dlq`;
    return {
      name,
      deadLetterQueue,
      binding: queueBinding(queue),
      concurrency,
    };
  });

  const generatedQueueConfig = {
    producers: queues.map(({ binding, name }) => ({ binding, queue: name })),
    consumers: queues.flatMap(({ name, deadLetterQueue, concurrency }) => [
      {
        queue: name,
        max_batch_size: 1,
        max_batch_timeout: 5,
        max_retries: JOB_RETRY_LIMIT,
        retry_delay: JOB_RETRY_DELAY_SECONDS,
        max_concurrency: concurrency,
        dead_letter_queue: deadLetterQueue,
      },
      {
        queue: deadLetterQueue,
        max_batch_size: 1,
        max_batch_timeout: 5,
        max_retries: 0,
        max_concurrency: 1,
      },
    ]),
  };

  return {
    ...baseConfig,
    name: prefix,
    vars: {
      ...(baseConfig.vars || {}),
      KONDIS_CLOUD_NODE_PROCESSOR_ENABLED: nodeProcessorEnabled ? 'true' : 'false',
    },
    hyperdrive: [{ binding: 'HYPERDRIVE', id: hyperdriveId }],
    r2_buckets: [{ binding: 'STORAGE_BUCKET', bucket_name: `${prefix}-storage` }],
    durable_objects: {
      bindings: [{ name: 'REALTIME', class_name: 'RealtimeDurableObject' }],
    },
    migrations: [{ tag: 'realtime-v1', new_sqlite_classes: ['RealtimeDurableObject'] }],
    services: [...(baseConfig.services || []), { binding: 'QUEUE_EXECUTOR', service: `${prefix}-queue-executor` }],
    queues: generatedQueueConfig,
    triggers: {
      crons: [
        ...CRON_JOBS.filter(({ item }) => nodeProcessorEnabled || CLOUD_JOB_CONSUMER[item.name] === 'worker').map(
          ({ cron }) => cron,
        ),
        '* * * * *',
      ],
    },
  };
};

const generateQueueExecutorConfig = ({ baseConfig, environment, hyperdriveId }) => {
  const prefix = `${baseConfig.name}-${environment}`;
  const queues = Object.keys(JOB_CONCURRENCY);
  const { migrations: _migrations, triggers: _triggers, ...config } = baseConfig;
  return {
    ...config,
    name: `${prefix}-queue-executor`,
    main: 'src/cloudflare/queue-executor.ts',
    workers_dev: false,
    preview_urls: false,
    placement: { region: 'aws:eu-north-1' },
    r2_buckets: [{ binding: 'STORAGE_BUCKET', bucket_name: `${prefix}-storage` }],
    durable_objects: {
      bindings: [{ name: 'REALTIME', class_name: 'RealtimeDurableObject', script_name: prefix }],
    },
    hyperdrive: [{ binding: 'HYPERDRIVE', id: hyperdriveId }],
    queues: {
      producers: queues.map((queue) => ({ binding: queueBinding(queue), queue: queueName(prefix, queue) })),
    },
  };
};

module.exports = { generateCloudflareConfig, generateQueueExecutorConfig, parseJsonc };
