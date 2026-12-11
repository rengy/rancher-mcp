const CPU_UNITS: Record<string, number> = { n: 1 / 1_000_000, u: 1 / 1_000, m: 1, '': 1000 };
const MEMORY_UNITS: Record<string, number> = {
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  K: 1000,
  M: 1000 ** 2,
  G: 1000 ** 3,
  T: 1000 ** 4,
  P: 1000 ** 5,
  '': 1,
};

function splitQuantity(value: string): { number: number; unit: string } | null {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([A-Za-z]*)$/.exec(value.trim());
  if (!match?.[1]) return null;
  return { number: Number(match[1]), unit: match[2] ?? '' };
}

/** CPU quantity to millicores (1 core = 1000m). */
export function parseCpuMilli(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = splitQuantity(value);
  if (!parsed) return null;
  const factor = CPU_UNITS[parsed.unit];
  return factor === undefined ? null : parsed.number * factor;
}

/** Memory/storage quantity to bytes. Bare numbers are bytes (Rancher requested memory). */
export function parseBytes(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = splitQuantity(value);
  if (!parsed) return null;
  const factor = MEMORY_UNITS[parsed.unit];
  return factor === undefined ? null : parsed.number * factor;
}

export function percentOf(used: unknown, total: unknown): number | null {
  if (typeof used === 'string' && typeof total === 'string') {
    const usedCpu = parseCpuMilli(used);
    const totalCpu = parseCpuMilli(total);
    if (usedCpu !== null && totalCpu !== null && totalCpu > 0) {
      return Math.round((usedCpu / totalCpu) * 1000) / 10;
    }
  }
  const usedBytes = parseBytes(used);
  const totalBytes = parseBytes(total);
  if (usedBytes === null || totalBytes === null || totalBytes <= 0) return null;
  return Math.round((usedBytes / totalBytes) * 1000) / 10;
}
