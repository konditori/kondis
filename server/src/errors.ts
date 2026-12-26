import { Data } from 'effect';

export enum HttpStatus {
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  CONFLICT = 409,
  PAYLOAD_TOO_LARGE = 413,
  TOO_MANY_REQUESTS = 429,
  NOT_IMPLEMENTED = 501,
  INTERNAL_SERVER_ERROR = 500,
}

/**
Fields shared by the domain failures that the API reports to clients.
`message` is shown to the client; `details` replaces the default body when a client needs extra fields.
*/
type DomainErrorFields = {
  readonly message?: string;
  readonly cause?: unknown;
  readonly details?: Readonly<Record<string, unknown>>;
};

export class BadRequestError extends Data.TaggedError('BadRequestError')<DomainErrorFields> {}
export class UnauthorizedError extends Data.TaggedError('UnauthorizedError')<DomainErrorFields> {}
export class ForbiddenError extends Data.TaggedError('ForbiddenError')<DomainErrorFields> {}
export class NotFoundError extends Data.TaggedError('NotFoundError')<DomainErrorFields> {}
export class ConflictError extends Data.TaggedError('ConflictError')<DomainErrorFields> {}
export class PayloadTooLargeError extends Data.TaggedError('PayloadTooLargeError')<DomainErrorFields> {}

export class TooManyRequestsError extends Data.TaggedError('TooManyRequestsError')<{
  readonly message: string;
  readonly retryAfterSeconds: number;
}> {}

export class UnsupportedOperationError extends Data.TaggedError('UnsupportedOperationError')<{
  readonly message: string;
}> {
  constructor(message = 'This operation is not supported by the current backend') {
    super({ message });
  }
}

/**
A database, storage, queue or platform call failed. The original rejection is kept as `cause`
so the Promise edge can rethrow it unchanged.
*/
export class InfrastructureError extends Data.TaggedError('InfrastructureError')<{
  readonly message: string;
  readonly cause: unknown;
}> {
  static from(cause: unknown): InfrastructureError {
    return new InfrastructureError({ message: cause instanceof Error ? cause.message : String(cause), cause });
  }
}

/**
Whether the database refused a write because of its data (SQLSTATE classes 22 and 23). Trying again cannot help, unlike
after a lost connection.
*/
export const isDataError = (error: unknown): boolean => {
  const { code } = (error instanceof InfrastructureError ? (error.cause ?? {}) : {}) as { code?: unknown };
  return typeof code === 'string' && /^2[23]...$/.test(code);
};

/**
Whether a failed database write broke a unique constraint, optionally a specific one.
*/
export const isUniqueViolation = (error: unknown, constraint?: string): boolean => {
  const cause = error instanceof InfrastructureError ? error.cause : error;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { code?: string }).code === '23505' &&
    (!constraint || (cause as { constraint?: string }).constraint === constraint)
  );
};

/**
A background job cannot complete. The message is stored on the job (and on the upload or import item).
*/
export class JobError extends Data.TaggedError('JobError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type DomainError =
  | BadRequestError
  | UnauthorizedError
  | ForbiddenError
  | NotFoundError
  | ConflictError
  | PayloadTooLargeError
  | TooManyRequestsError
  | UnsupportedOperationError;

/**
Every failure a service may report through its typed error channel.
*/
export type AppError = DomainError | InfrastructureError | JobError;

const DOMAIN_ERROR_STATUS = {
  BadRequestError: { status: HttpStatus.BAD_REQUEST, description: 'Bad Request' },
  UnauthorizedError: { status: HttpStatus.UNAUTHORIZED, description: 'Unauthorized' },
  ForbiddenError: { status: HttpStatus.FORBIDDEN, description: 'Forbidden' },
  NotFoundError: { status: HttpStatus.NOT_FOUND, description: 'Not Found' },
  ConflictError: { status: HttpStatus.CONFLICT, description: 'Conflict' },
  PayloadTooLargeError: { status: HttpStatus.PAYLOAD_TOO_LARGE, description: 'Payload Too Large' },
  TooManyRequestsError: { status: HttpStatus.TOO_MANY_REQUESTS, description: 'Too Many Requests' },
  UnsupportedOperationError: { status: HttpStatus.NOT_IMPLEMENTED, description: 'Not Implemented' },
} as const satisfies Record<DomainError['_tag'], { status: HttpStatus; description: string }>;

export const isDomainError = (error: unknown): error is DomainError =>
  error instanceof Error &&
  '_tag' in error &&
  typeof error._tag === 'string' &&
  Object.hasOwn(DOMAIN_ERROR_STATUS, error._tag);

export type HttpErrorResponse = {
  status: HttpStatus;
  /**
  The client-facing message, also used by the MCP adapter.
  */
  message: string;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
};

/**
The one place that turns a domain failure into an HTTP status, body and headers.
*/
export const toHttpError = (error: DomainError): HttpErrorResponse => {
  const { status, description } = DOMAIN_ERROR_STATUS[error._tag];
  switch (error._tag) {
    case 'TooManyRequestsError': {
      return {
        status,
        message: error.message,
        body: { statusCode: status, message: error.message },
        headers: { 'Retry-After': String(error.retryAfterSeconds) },
      };
    }
    case 'UnsupportedOperationError': {
      return {
        status,
        message: error.message,
        body: { message: error.message, error: description, statusCode: status },
      };
    }
    default: {
      if (error.details) {
        const message = error.message || description;
        return { status, message, body: { statusCode: status, message, ...error.details } };
      }
      if (error.message) {
        return {
          status,
          message: error.message,
          body: { message: error.message, error: description, statusCode: status },
        };
      }
      return { status, message: description, body: { message: description, statusCode: status } };
    }
  }
};
