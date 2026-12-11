import { MockAgent, setGlobalDispatcher } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { EnvironmentResolver } from '../../src/app.js';
import type { AppConfig } from '../../src/config/schema.js';
import type { Logger } from '../../src/infra/logger.js';
import { InventoryService } from '../../src/services/inventory.js';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const config: AppConfig = {
  transport: 'stdio',
  mode: 'read-only',
  toolsets: ['inventory'],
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

function service(): InventoryService {
  return new InventoryService(new EnvironmentResolver(config, logger), config, logger);
}

describe('InventoryService', () => {
  it('resolves a cluster name and aggregates visible/inferred projects', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get('https://rancher.test');
    pool.intercept({ path: '/v3/clusters?limit=500', method: 'GET' }).reply(200, {
      data: [{ id: 'c-1', name: 'dev', state: 'active' }],
    });
    pool.intercept({ path: '/v3/clusters/c-1/projects?limit=500', method: 'GET' }).reply(200, {
      data: [{ id: 'c-1:p-1', name: '大数据', state: 'active' }],
    });
    pool.intercept({ path: '/k8s/clusters/c-1/v1/namespaces?limit=1000', method: 'GET' }).reply(200, {
      data: [
        {
          metadata: {
            name: 'demo',
            labels: { 'field.cattle.io/projectId': 'p-1' },
            annotations: { 'field.cattle.io/projectId': 'c-1:p-1' },
          },
        },
        {
          metadata: {
            name: 'legacy',
            labels: { 'field.cattle.io/projectId': 'p-2' },
            annotations: { 'field.cattle.io/projectId': 'c-1:p-2' },
          },
        },
      ],
    });
    setGlobalDispatcher(agent);

    const inventory = service();
    const resolved = await inventory.resolveCluster('dev');
    expect(resolved.clusterId).toBe('c-1');

    const projects = await inventory.buildProjects('c-1');
    expect(projects.items).toHaveLength(2);
    expect(projects.items.find((project) => project.id === 'c-1:p-1')).toMatchObject({
      name: '大数据',
      namespaceCount: 1,
      accessible: true,
    });
    expect(projects.items.find((project) => project.id === 'c-1:p-2')).toMatchObject({
      name: null,
      namespaceCount: 1,
      accessible: false,
    });
  });

  it('caches cluster lists', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get('https://rancher.test');
    pool.intercept({ path: '/v3/clusters?limit=500', method: 'GET' }).reply(200, {
      data: [{ id: 'c-1', name: 'dev' }],
    });
    setGlobalDispatcher(agent);

    const inventory = service();
    expect(await inventory.listClusters()).toHaveLength(1);
    expect(await inventory.listClusters()).toHaveLength(1);
  });
});
