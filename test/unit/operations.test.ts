import { MockAgent, setGlobalDispatcher } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { EnvironmentResolver } from '../../src/app.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Logger } from '../../src/infra/logger.js';
import { OperationsService } from '../../src/services/operations.js';

const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
const config: AppConfig = {
  transport: 'stdio',
  mode: 'read-only',
  toolsets: ['diagnose'],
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

describe('OperationsService', () => {
  it('redacts token and --set values', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    agent
      .get('https://rancher.test')
      .intercept({ path: '/k8s/clusters/c-1/v1/catalog.cattle.io.operations?limit=200', method: 'GET' })
      .reply(200, {
        data: [
          {
            metadata: { namespace: 'mbd', name: 'helm-op-1', creationTimestamp: new Date().toISOString() },
            status: {
              action: 'upgrade',
              releaseName: 'zookeeper',
              token: 'secret-token',
              command: ['helm', 'upgrade', '--set', 'password=plain', 'oci://repo/chart'],
              conditions: [{ type: 'Stalled', status: 'True', error: true, message: 'exit code: 123' }],
            },
          },
        ],
      });
    setGlobalDispatcher(agent);
    const service = new OperationsService(new EnvironmentResolver(config, logger));
    const [operation] = await service.list('c-1', {});
    expect(operation?.error).toBe(true);
    expect(JSON.stringify(operation)).not.toContain('secret-token');
    expect(JSON.stringify(operation)).not.toContain('plain');
    expect(operation?.command).toContain('--set password=***');
  });
});
