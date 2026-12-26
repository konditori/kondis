import { describe, expect, it } from 'vitest';

import {
  BadRequestError,
  ConflictError,
  InfrastructureError,
  isDomainError,
  NotFoundError,
  PayloadTooLargeError,
  toHttpError,
  TooManyRequestsError,
} from 'src/errors';

describe('domain errors', () => {
  it('maps a message to the established named response shape', () => {
    expect(toHttpError(new BadRequestError({ message: 'Invalid request' }))).toEqual({
      status: 400,
      message: 'Invalid request',
      body: { message: 'Invalid request', error: 'Bad Request', statusCode: 400 },
    });
    expect(toHttpError(new NotFoundError({ message: 'Person does not exist' })).body).toEqual({
      message: 'Person does not exist',
      error: 'Not Found',
      statusCode: 404,
    });
  });

  it('falls back to the status description without a message', () => {
    expect(toHttpError(new PayloadTooLargeError({}))).toEqual({
      status: 413,
      message: 'Payload Too Large',
      body: { message: 'Payload Too Large', statusCode: 413 },
    });
  });

  it('adds details for clients that need extra fields', () => {
    expect(
      toHttpError(new ConflictError({ message: 'Finish the workout first', details: { activeWorkoutId: 'w1' } })).body,
    ).toEqual({ statusCode: 409, message: 'Finish the workout first', activeWorkoutId: 'w1' });
  });

  it('preserves retry instructions for rate limits', () => {
    expect(toHttpError(new TooManyRequestsError({ message: 'Try again later', retryAfterSeconds: 42 }))).toEqual({
      status: 429,
      message: 'Try again later',
      body: { statusCode: 429, message: 'Try again later' },
      headers: { 'Retry-After': '42' },
    });
  });

  it('does not treat infrastructure failures or plain errors as domain errors', () => {
    expect(isDomainError(new BadRequestError({ message: 'Invalid request' }))).toBe(true);
    expect(isDomainError(InfrastructureError.from(new Error('connection reset')))).toBe(false);
    expect(isDomainError(new Error('boom'))).toBe(false);
  });
});
