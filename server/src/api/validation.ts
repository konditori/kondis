import { createMiddleware } from 'hono/factory';
import type { z } from 'zod';

import type { ApiEnv } from 'src/api/auth';
import { BadRequestError, PayloadTooLargeError } from 'src/errors';

const JSON_BODY_LIMIT_BYTES = 100 * 1024;
export class RequestValidationError extends Error {
  constructor(readonly issues: z.core.$ZodIssue[]) {
    super('Validation failed');
  }
}

export const parseRequest = <Schema extends z.ZodType>(schema: Schema, input: unknown): z.infer<Schema> => {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new RequestValidationError(result.error.issues);
  }
  return result.data;
};

/**
Accepts a JSON body of at most `limitBytes`. Most bodies are small; a route whose body may be larger says so.
*/
export const jsonBodyLimit = (limitBytes: number) =>
  createMiddleware<ApiEnv>(async (context, next) => {
    const contentType = context.req.header('Content-Type') ?? '';
    if (!/^application\/([a-z-.]+\+)?json(?:\s*;|$)/i.test(contentType)) {
      throw new BadRequestError({ message: 'Content-Type must be application/json' });
    }

    const contentLength = context.req.header('Content-Length');
    if (contentLength !== undefined && Number(contentLength) > limitBytes) {
      throw new PayloadTooLargeError({});
    }

    if (contentLength === undefined) {
      const reader = context.req.raw.clone().body?.getReader();
      if (reader) {
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          size += value.byteLength;
          if (size > limitBytes) {
            void reader.cancel();
            throw new PayloadTooLargeError({});
          }
        }
      }
    }

    try {
      await context.req.json();
    } catch {
      throw new BadRequestError({ message: 'Request body is not valid JSON' });
    }
    await next();
  });

export const jsonBodyMiddleware = jsonBodyLimit(JSON_BODY_LIMIT_BYTES);
