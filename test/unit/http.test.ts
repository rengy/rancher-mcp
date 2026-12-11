import { afterEach, describe, expect, it } from 'vitest';
import { createAppContext } from '../../src/app.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Logger } from '../../src/infra/logger.js';
import { type HttpRunningTransport, startHttpServer } from '../../src/transports/http.js';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    transport: 'http',
    mode: 'read-only',
    toolsets: ['discovery'],
    endpoints: [
      {
        name: 'default',
        aliases: [],
        baseUrl: 'https://rancher.example.com',
        token: 'token-abc:def',
        tls: { verify: true },
        timeoutMs: 30_000,
        concurrency: 6,
        source: 'env',
      },
    ],
    defaultEndpoint: 'default',
    http: {
      host: '127.0.0.1',
      port: 0,
      path: '/mcp',
      allowedHosts: [],
      corsOrigins: [],
      allowInsecureHttp: false,
      trustProxy: false,
    },
    limits: { maxResponseBytes: 262_144, maxListItems: 200, logBytes: 262_144 },
    cache: { ttlMs: 10_000, maxEntries: 300 },
    log: { level: 'error', format: 'json' },
    ...overrides,
  };
}

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0.0' },
  },
});

let running: HttpRunningTransport | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(overrides: Partial<AppConfig> = {}): Promise<string> {
  const cfg = config(overrides);
  running = await startHttpServer(createAppContext(cfg, logger));
  return `http://127.0.0.1:${running.port}`;
}

describe('http transport', () => {
  it('serves healthz', async () => {
    const base = await start();
    const res = await fetch(`${base}/healthz`);
    const body = (await res.json()) as { status: string; tools: number };
    expect(res.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.tools).toBe(2);
  });

  it('requires a bearer token when configured', async () => {
    const base = await start({
      http: { ...config().http, authToken: 'test-token' },
    });
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const denied = await fetch(`${base}/mcp`, { method: 'POST', headers, body: INITIALIZE });
    expect(denied.status).toBe(401);

    const allowed = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { ...headers, authorization: 'Bearer test-token' },
      body: INITIALIZE,
    });
    expect(allowed.status).toBe(200);
  });

  it('rejects an explicit auth token env that is missing', async () => {
    const cfg = config({ http: { ...config().http, authTokenEnv: 'MISSING_TOKEN_FOR_TEST' } });
    await expect(startHttpServer(createAppContext(cfg, logger))).rejects.toThrow('MISSING_TOKEN_FOR_TEST');
  });

  it('handles CORS preflight and rejects unknown origins', async () => {
    const base = await start({
      http: { ...config().http, corsOrigins: ['https://app.example.com'] },
    });
    const allowed = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.example.com',
        'access-control-request-method': 'POST',
      },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.example.com');

    const denied = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example.com',
        'access-control-request-method': 'POST',
      },
    });
    expect(denied.status).toBe(403);
  });

  it('refuses non-loopback without auth', async () => {
    const cfg = config({ http: { ...config().http, host: '0.0.0.0' } });
    await expect(startHttpServer(createAppContext(cfg, logger))).rejects.toThrow('需要 HTTP 鉴权');
  });
});
