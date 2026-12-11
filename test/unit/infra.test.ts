import { describe, expect, it } from 'vitest';
import { TtlCache } from '../../src/infra/cache.js';
import { maskSecret, redactText, redactValue } from '../../src/infra/redact.js';

describe('redact', () => {
  it('masks short and long secrets', () => {
    expect(maskSecret('token-abc:def')).toBe('***');
    expect(maskSecret('token-abcdefghijklmnop:secret')).toBe('token-ab…cret');
    expect(maskSecret('')).toBe('');
  });

  it('redacts token-shaped strings', () => {
    expect(redactText('Authorization: Bearer token-abc:def')).toBe('Authorization: Bearer ***');
    expect(redactValue({ token: 'token-abc:def', nested: { password: 'p@ss' } })).toEqual({
      token: '***',
      nested: { password: '***' },
    });
  });
});

describe('TtlCache', () => {
  it('evicts the least recently used entry', () => {
    const cache = new TtlCache<string, number>(60_000, 2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')?.value).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.value).toBe(1);
  });

  it('invalidates by prefix', () => {
    const cache = new TtlCache<string, number>(60_000, 10);
    cache.set('dev|c-1|pods', 1);
    cache.set('dev|c-2|pods', 2);
    cache.set('prod|c-1|pods', 3);
    expect(cache.invalidatePrefix('dev|')).toBe(2);
    expect(cache.get('prod|c-1|pods')?.value).toBe(3);
  });
});
