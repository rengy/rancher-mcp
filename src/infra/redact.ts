const SECRET_KEY = /token|secret|authorization|password|credential/i;
const TOKEN_PATTERN = /token-[a-z0-9]+:[a-z0-9]+/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=:-]+/gi;

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 16) return '***';
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export function redactText(value: string): string {
  return value.replace(BEARER_PATTERN, 'Bearer ***').replace(TOKEN_PATTERN, 'token-***:***');
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key) && typeof item === 'string') {
      result[key] = maskSecret(item);
    } else {
      result[key] = redactValue(item, depth + 1);
    }
  }
  return result;
}
