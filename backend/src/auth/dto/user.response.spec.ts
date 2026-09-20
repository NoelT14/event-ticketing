import { Role } from '../../users/role.js';
import type { User } from '../../users/user.entity.js';
import { toUserResponse } from './user.response.js';

describe('toUserResponse', () => {
  const base = {
    id: 'user-1',
    email: 'someone@example.com',
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$fake',
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: null,
    credits: 100,
  };

  it('exposes only id, email, role and organizationId', () => {
    const user = {
      ...base,
      role: Role.Admin,
      organizationId: null,
    } satisfies User;

    // Whole-object equality, so a column added later cannot leak by being
    // forgotten here.
    expect(toUserResponse(user)).toEqual({
      id: 'user-1',
      email: 'someone@example.com',
      role: Role.Admin,
      organizationId: null,
      credits: 100,
    });
  });

  it('passes through the organization an organizer belongs to', () => {
    const user = {
      ...base,
      role: Role.Organizer,
      organizationId: 'org-1',
    } satisfies User;

    expect(toUserResponse(user)).toEqual({
      id: 'user-1',
      email: 'someone@example.com',
      role: Role.Organizer,
      organizationId: 'org-1',
      credits: 100,
    });
  });
});
