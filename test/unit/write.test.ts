import { MockAgent, setGlobalDispatcher } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { EnvironmentResolver } from '../../src/app.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Logger } from '../../src/infra/logger.js';
import { WriteService } from '../../src/services/write.js';

const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
const config: AppConfig = {
  transport: 'stdio',
  mode: 'standard',
  toolsets: ['workloads'],
  endpoints: [
    {
      name: 'default',
      aliases: [],
      baseUrl: 'https://rancher.test',
      token: 'token-abc:def',
      tls: { verify: true },
      timeoutMs: 5_000,
      concurrency: 2,
      source: 'env',
    },
  ],
  defaultEndpoint: 'default',
  http: {
    host: '127.0.0.1',
    port: 8973,
    path: '/mcp',
    allowedHosts: [],
    corsOrigins: [],
    allowInsecureHttp: false,
    trustProxy: false,
  },
  limits: { maxResponseBytes: 262_144, maxListItems: 200, logBytes: 262_144 },
  cache: { ttlMs: 10_000, maxEntries: 300 },
  log: { level: 'error', format: 'json' },
};

let agent: MockAgent | undefined;
afterEach(async () => {
  await agent?.close();
  agent = undefined;
});

function service(): WriteService {
  return new WriteService(new EnvironmentResolver(config, logger));
}

function mockClusterAndWorkload(): void {
  agent = new MockAgent();
  agent.disableNetConnect();
  const pool = agent.get('https://rancher.test');
  pool
    .intercept({ path: '/v3/clusters?limit=500', method: 'GET' })
    .reply(200, {
      data: [{ id: 'c-1', name: 'dev' }],
    })
    .persist();
  pool
    .intercept({ path: '/k8s/clusters/c-1/v1/apps.deployments/demo/demo-api', method: 'GET' })
    .reply(200, { metadata: { name: 'demo-api' }, spec: { replicas: 3 }, status: { readyReplicas: 3 } })
    .persist();
  setGlobalDispatcher(agent);
}

describe('WriteService', () => {
  it('returns a preview and token before restarting', async () => {
    mockClusterAndWorkload();
    const result = await service().restart('dev', 'deployment', 'demo', 'demo-api');
    expect(result.status).toBe('confirmation_required');
    expect(String(result.preview)).toContain('3/3');
    expect(typeof result.confirmToken).toBe('string');
  });

  it('rejects a token for another target', async () => {
    mockClusterAndWorkload();
    const first = await service().restart('dev', 'deployment', 'demo', 'demo-api');
    await expect(
      service().restart('dev', 'deployment', 'demo', 'demo-api', undefined, `${String(first.confirmToken)}x`),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('previews scaling without mutating', async () => {
    mockClusterAndWorkload();
    const result = await service().scale('dev', 'deployment', 'demo', 'demo-api', 5);
    expect(result.status).toBe('confirmation_required');
    expect(String(result.preview)).toContain('从 3 扩缩到 5');
  });
});
