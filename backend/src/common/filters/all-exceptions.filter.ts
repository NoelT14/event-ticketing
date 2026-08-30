import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  type ApiErrorResponse,
  isValidationFailureDetail,
  type ValidationFailureDetail,
} from '../types/api-error-response.js';

interface DescribedError {
  statusCode: number;
  error: string;
  message: string;
  details?: ValidationFailureDetail[];
}

/**
 * The shape used by the `http-errors` package, which Express and body-parser
 * throw. `expose` is set by that library to `status < 500` and means "this
 * message is safe to show the client", so it is exactly the signal we need to
 * distinguish a client mistake from a server fault.
 */
interface ExposedHttpError {
  status: number;
  expose: true;
  message: string;
}

function isExposedHttpError(value: unknown): value is ExposedHttpError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as {
    status?: unknown;
    expose?: unknown;
    message?: unknown;
  };

  return (
    typeof candidate.status === 'number' &&
    candidate.status >= 400 &&
    candidate.status < 500 &&
    candidate.expose === true &&
    typeof candidate.message === 'string'
  );
}

/** Turns HttpStatus.PAYLOAD_TOO_LARGE into "Payload Too Large". */
function reasonPhrase(statusCode: number): string {
  const key: unknown = HttpStatus[statusCode];

  if (typeof key !== 'string') {
    return 'Error';
  }

  return key
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Catches everything, so no error can reach the client in a shape the client
 * has not been told about.
 *
 * Anything that is not an HttpException becomes a flat 500 with a fixed
 * message. The failure mode this prevents is information disclosure: raw error
 * text leaks SQL fragments, absolute file paths and library versions, which is
 * free reconnaissance. The full error, stack included, always goes to the log
 * instead, in every environment. There is no "show details in development"
 * switch: the terminal is right there, and the switch is exactly what gets
 * left on by accident.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const described = this.describe(exception);

    const body: ApiErrorResponse = {
      statusCode: described.statusCode,
      error: described.error,
      message: described.message,
      // originalUrl, not url. Express strips the mount path from `req.url`
      // inside a mounted router, and Nest mounts its not-found handler at the
      // global prefix, so a 404 would otherwise report `/does-not-exist` while
      // every other error reported `/api/v1/...`.
      path: request.originalUrl,
      timestamp: new Date().toISOString(),
      ...(described.details === undefined
        ? {}
        : { details: described.details }),
    };

    this.log(exception, request, described);

    response.status(described.statusCode).json(body);
  }

  private describe(exception: unknown): DescribedError {
    if (!(exception instanceof HttpException)) {
      // Body-parser rejections (oversized payload, malformed JSON) arrive here
      // rather than as HttpExceptions, because they are thrown by Express
      // middleware before Nest's pipeline. Without this they would all be
      // reported as 500, telling a client that its own mistake was our fault.
      if (isExposedHttpError(exception)) {
        return {
          statusCode: exception.status,
          error: reasonPhrase(exception.status),
          message: exception.message,
        };
      }

      return {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        error: 'Internal Server Error',
        message: 'Internal server error',
      };
    }

    const statusCode = exception.getStatus();
    const payload = exception.getResponse();

    if (typeof payload === 'string') {
      return { statusCode, error: reasonPhrase(statusCode), message: payload };
    }

    const record = payload as Record<string, unknown>;

    return {
      statusCode,
      error:
        typeof record.error === 'string'
          ? record.error
          : reasonPhrase(statusCode),
      message: this.readMessage(record, exception),
      details: this.readDetails(record.details),
    };
  }

  private readMessage(
    record: Record<string, unknown>,
    exception: HttpException,
  ): string {
    if (typeof record.message === 'string') {
      return record.message;
    }

    if (Array.isArray(record.message)) {
      return record.message
        .filter((part) => typeof part === 'string')
        .join('; ');
    }

    return exception.message;
  }

  private readDetails(value: unknown): ValidationFailureDetail[] | undefined {
    if (!Array.isArray(value)) {
      return undefined;
    }

    const details = value.filter(isValidationFailureDetail);

    return details.length > 0 ? details : undefined;
  }

  /**
   * 5xx is a server incident and gets the stack. 4xx is a client sending bad
   * input, which is normal traffic and must not drown the logs at error level.
   */
  private log(
    exception: unknown,
    request: Request,
    described: DescribedError,
  ): void {
    const context = `${request.method} ${request.originalUrl} ${String(described.statusCode)}`;

    if (described.statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        context,
        exception instanceof Error ? exception.stack : String(exception),
      );
      return;
    }

    this.logger.warn(`${context} ${described.message}`);
  }
}
