import { BadRequestException } from '@nestjs/common';
import { ValidationError } from 'class-validator';
import {
  flattenValidationErrors,
  validationExceptionFactory,
} from './validation-exception-factory.js';

function validationError(
  property: string,
  constraints?: Record<string, string>,
  children?: ValidationError[],
): ValidationError {
  const error = new ValidationError();
  error.property = property;

  if (constraints !== undefined) {
    error.constraints = constraints;
  }

  if (children !== undefined) {
    error.children = children;
  }

  return error;
}

describe('flattenValidationErrors', () => {
  it('returns one entry per failing field', () => {
    const errors = [
      validationError('email', { isEmail: 'email must be an email' }),
      validationError('password', { minLength: 'password is too short' }),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'email', constraints: ['email must be an email'] },
      { field: 'password', constraints: ['password is too short'] },
    ]);
  });

  it('collects every broken rule for a single field', () => {
    const errors = [
      validationError('password', {
        minLength: 'password is too short',
        matches: 'password needs a digit',
      }),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      {
        field: 'password',
        constraints: ['password is too short', 'password needs a digit'],
      },
    ]);
  });

  it('builds dotted paths for nested objects', () => {
    const errors = [
      validationError('organizer', undefined, [
        validationError('email', { isEmail: 'email must be an email' }),
      ]),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'organizer.email', constraints: ['email must be an email'] },
    ]);
  });

  it('builds indexed paths for arrays', () => {
    const errors = [
      validationError('tickets', undefined, [
        validationError('0', undefined, [
          validationError('quantity', {
            isPositive: 'quantity must be positive',
          }),
        ]),
      ]),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      {
        field: 'tickets.0.quantity',
        constraints: ['quantity must be positive'],
      },
    ]);
  });

  it('reports a field that both fails itself and has failing children', () => {
    const errors = [
      validationError('organizer', { isDefined: 'organizer must be defined' }, [
        validationError('email', { isEmail: 'email must be an email' }),
      ]),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'organizer', constraints: ['organizer must be defined'] },
      { field: 'organizer.email', constraints: ['email must be an email'] },
    ]);
  });

  it('returns nothing when there are no errors', () => {
    expect(flattenValidationErrors([])).toEqual([]);
  });
});

describe('validationExceptionFactory', () => {
  it('produces a 400 carrying the structured details', () => {
    const exception = validationExceptionFactory([
      validationError('email', { isEmail: 'email must be an email' }),
    ]);

    expect(exception).toBeInstanceOf(BadRequestException);
    expect(exception.getStatus()).toBe(400);
    expect(exception.getResponse()).toEqual({
      message: 'Validation failed',
      details: [{ field: 'email', constraints: ['email must be an email'] }],
    });
  });
});
