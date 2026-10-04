import { ConflictException } from '@nestjs/common';
import { withRetry } from './with-retry.js';

function pgError(code: string): Error & { code: string } {
  return Object.assign(new Error(`postgres said ${code}`), { code });
}

describe('withRetry', () => {
  it('returns the value without retrying when the work succeeds', async () => {
    const work = vi.fn().mockResolvedValue('ok');

    await expect(withRetry(work)).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(1);
  });

  // 40001 and 40P01 both mean the database gave up on your behalf and nothing
  // was written, so replaying the whole transaction is safe.
  it.each([
    ['a serialization failure', '40001'],
    ['a deadlock', '40P01'],
  ])('retries %s and then succeeds', async (_label, code) => {
    const work = vi
      .fn()
      .mockRejectedValueOnce(pgError(code))
      .mockResolvedValue('ok');

    await expect(withRetry(work)).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('keeps retrying up to the limit', async () => {
    const work = vi
      .fn()
      .mockRejectedValueOnce(pgError('40001'))
      .mockRejectedValueOnce(pgError('40P01'))
      .mockResolvedValue('ok');

    await expect(withRetry(work, 3)).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('gives up after the last attempt and rethrows', async () => {
    const work = vi.fn().mockRejectedValue(pgError('40001'));

    await expect(withRetry(work, 3)).rejects.toMatchObject({ code: '40001' });
    expect(work).toHaveBeenCalledTimes(3);
  });

  // Sold out is the correct answer. Replaying it burns a connection to get the
  // same 409.
  it('does not retry a business conflict', async () => {
    const work = vi
      .fn()
      .mockRejectedValue(new ConflictException('Not enough tickets left'));

    await expect(withRetry(work)).rejects.toBeInstanceOf(ConflictException);
    expect(work).toHaveBeenCalledTimes(1);
  });

  // A unique violation will violate again.
  it('does not retry a unique violation', async () => {
    const work = vi.fn().mockRejectedValue(pgError('23505'));

    await expect(withRetry(work)).rejects.toMatchObject({ code: '23505' });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('does not retry an error with no SQLSTATE at all', async () => {
    const work = vi.fn().mockRejectedValue(new Error('something else'));

    await expect(withRetry(work)).rejects.toThrow('something else');
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('does not retry when the code is not a string', async () => {
    const work = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('odd'), { code: 40001 }));

    await expect(withRetry(work)).rejects.toThrow('odd');
    expect(work).toHaveBeenCalledTimes(1);
  });
});
