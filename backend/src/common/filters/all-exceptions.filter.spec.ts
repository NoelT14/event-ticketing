import {
  type ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ApiErrorResponse } from '../types/api-error-response.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

interface Captured {
  status?: number;
  body?: ApiErrorResponse;
}

function hostFor(captured: Captured): ArgumentsHost {
  const response = {
    status(code: number) {
      captured.status = code;
      return response;
    },
    json(body: ApiErrorResponse) {
      captured.body = body;
      return response;
    },
  };
  const request = {
    method: 'POST',
    url: '/inner',
    originalUrl: '/api/v1/events',
  };

  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();
  let errorLog: ReturnType<typeof vi.spyOn>;
  let warnLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnLog = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function handle(exception: unknown): Captured {
    const captured: Captured = {};
    filter.catch(exception, hostFor(captured));
    return captured;
  }

  it('wraps an HttpException in the envelope, with the full original path', () => {
    const { status, body } = handle(new NotFoundException('Event not found'));

    expect(status).toBe(404);
    expect(body).toEqual({
      statusCode: 404,
      error: 'Not Found',
      message: 'Event not found',
      path: '/api/v1/events',
      timestamp: expect.any(String),
    });
    expect(warnLog).toHaveBeenCalledOnce();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('passes validation details through and drops malformed ones', () => {
    const { body } = handle(
      new BadRequestException({
        message: 'Validation failed',
        details: [
          { field: 'quantity', constraints: ['quantity must be an integer'] },
          { field: 42 },
        ],
      }),
    );

    expect(body?.details).toEqual([
      { field: 'quantity', constraints: ['quantity must be an integer'] },
    ]);
  });

  it('reports an exposed http-errors failure with its own 4xx status', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      expose: true,
    });

    const { status, body } = handle(tooLarge);

    expect(status).toBe(413);
    expect(body?.error).toBe('Payload Too Large');
  });

  it.each([
    ['an unknown error', new Error('relation "users" does not exist')],
    [
      'a 5xx that claims to be exposable',
      Object.assign(new Error('upstream at 10.0.0.7'), {
        status: 502,
        expose: true,
      }),
    ],
    ['a thrown string', 'pg: password authentication failed'],
  ])('turns %s into a generic 500 and logs it in full', (_label, thrown) => {
    const { status, body } = handle(thrown);

    expect(status).toBe(500);
    expect(body).toMatchObject({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
    });
    expect(JSON.stringify(body)).not.toMatch(/relation|10\.0\.0\.7|password/);
    expect(errorLog).toHaveBeenCalledOnce();
  });
});
