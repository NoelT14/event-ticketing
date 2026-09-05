import { Role } from '../../users/role.js';
import type { User } from '../../users/user.entity.js';
import { toUserResponse } from './user.response.js';

describe('toUserResponse', () => {
  it('exposes only id, email and role', () => {
    const user = {
      id: 'user-1',
      email: 'someone@example.com',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$fake',
      role: Role.Admin,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies User;

    const response = toUserResponse(user);

    // Whole-object equality, so a column added later cannot leak by being
    // forgotten here.
    expect(response).toEqual({
      id: 'user-1',
      email: 'someone@example.com',
      role: Role.Admin,
    });
  });
});
