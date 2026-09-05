// Single source of truth for the password policy, so the seed script cannot
// create an admin whose password the register endpoint would have rejected.
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
