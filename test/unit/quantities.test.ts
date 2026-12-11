import { describe, expect, it } from 'vitest';
import { parseBytes, parseCpuMilli, percentOf } from '../../src/rancher/quantities.js';

describe('quantities', () => {
  it('parses CPU units to millicores', () => {
    expect(parseCpuMilli('908600m')).toBe(908600);
    expect(parseCpuMilli('2')).toBe(2000);
    expect(parseCpuMilli('500u')).toBeCloseTo(0.5);
    expect(parseCpuMilli('1000000n')).toBeCloseTo(1);
    expect(parseCpuMilli('bad')).toBeNull();
  });

  it('parses memory units to bytes', () => {
    expect(parseBytes('1Ki')).toBe(1024);
    expect(parseBytes('2Mi')).toBe(2 * 1024 ** 2);
    expect(parseBytes('1886326436')).toBe(1886326436);
    expect(parseBytes('bad')).toBeNull();
  });

  it('computes percentages', () => {
    expect(percentOf('500m', '1000m')).toBe(50);
    expect(percentOf('1Gi', '4Gi')).toBe(25);
    expect(percentOf('1', '0')).toBeNull();
  });
});
