import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import type { ValidationFailureDetail } from '../types/api-error-response.js';

/**
 * Turns class-validator's nested error tree into a flat list of
 * `{ field, constraints }`, with dotted paths for nested objects
 * (`organizer.email`) and indexed paths for arrays (`tickets.0.quantity`).
 */
export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): ValidationFailureDetail[] {
  const details: ValidationFailureDetail[] = [];

  for (const error of errors) {
    const path =
      parentPath === '' ? error.property : `${parentPath}.${error.property}`;

    if (error.constraints !== undefined) {
      details.push({
        field: path,
        constraints: Object.values(error.constraints),
      });
    }

    if (error.children !== undefined && error.children.length > 0) {
      details.push(...flattenValidationErrors(error.children, path));
    }
  }

  return details;
}

/**
 * Builds the structured payload at the point where the information still
 * exists. The alternative is letting the pipe stringify everything and having
 * the exception filter parse messages back apart, which is fragile.
 */
export function validationExceptionFactory(
  errors: ValidationError[],
): BadRequestException {
  return new BadRequestException({
    message: 'Validation failed',
    details: flattenValidationErrors(errors),
  });
}
