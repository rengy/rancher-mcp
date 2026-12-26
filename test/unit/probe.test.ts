import { MockAgent, setGlobalDispatcher } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { EndpointConfig } from '../../src/config/schema.js';
import type { Logger } from '../../src/infra/logger.js';
import { RancherClient } from '../../src/rancher/client.js';
import { probeEndpoint } from '../../src/rancher/probe.js';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const endpoint: EndpointConfig = {
  name: 'default',
  aliases: [],
  baseUrl: 'https://rancher.test',
  token: 'token-abc:def',
  tls: { verify: true },
  timeoutMs: 5_000,
  concurrency: 2,
  source: 'env',
};

let agent: MockAgent | undefined;

afterEach(async () => {
  await agent?.close();
  agent = undefined;
});

describe('probeEndpoint', () => {
  it('reads version, identity and clusters', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get('https://rancher.test');
    pool.intercept({ path: '/v3/settings/server-version', method: 'GET' }).reply(200, { value: 'v2.13.1' });
    pool
      .intercept({ path: '/v3/users?me=true', method: 'GET' })
      .reply(200, { data: [{ id: 'u-1', username: 'demo-user' }] });
    pool
      .intercept({ path: '/v3/clusters?limit=200', method: 'GET' })
      .reply(200, { data: [{ id: 'c-1', state: 'active' }], pagination: { total: 1 } });
    setGlobalDispatcher(agent);

    const client = new RancherClient(endpoint, logger);
    const report = await probeEndpoint(client);
    await client.close();

    expect(report.serverVersion).toBe('v2.13.1');
    expect(report.user?.username).toBe('demo-user');
    expect(report.status).toBe('ok');
    expect(report.clusters).toEqual({ total: 1, active: 1, scanned: 1 });
    expect(report.problems).toEqual([]);
  });

  it('uses the API version from the configured endpoint', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get('https://rancher.test');
    pool.intercept({ path: '/v4/settings/server-version', method: 'GET' }).reply(200, { value: 'v2.13.1' });
    pool
      .intercept({ path: '/v4/users?me=true', method: 'GET' })
      .reply(200, { data: [{ id: 'u-1', username: 'demo-user' }] });
    pool
      .intercept({ path: '/v4/clusters?limit=200', method: 'GET' })
      .reply(200, { data: [{ id: 'c-1', state: 'active' }], pagination: { total: 1 } });
    setGlobalDispatcher(agent);

    const client = new RancherClient({ ...endpoint, baseUrl: 'https://rancher.test', apiPrefix: '/v4' }, logger);
    const report = await probeEndpoint(client);
    await client.close();

    expect(report.serverVersion).toBe('v2.13.1');
    expect(report.problems).toEqual([]);
  });

  it('reports unauthorized without throwing', async () => {
    agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get('https://rancher.test');
    pool
      .intercept({ path: '/v3/settings/server-version', method: 'GET' })
      .reply(401, { message: 'Unauthorized 401: must authenticate' });
    pool.intercept({ path: '/v3/users?me=true', method: 'GET' }).reply(401, { message: 'Unauthorized' });
    pool.intercept({ path: '/v3/clusters?limit=200', method: 'GET' }).reply(401, { message: 'Unauthorized' });
    setGlobalDispatcher(agent);

    const client = new RancherClient(endpoint, logger);
    const report = await probeEndpoint(client);
    await client.close();

    expect(report.serverVersion).toBeNull();
    expect(report.status).toBe('unauthenticated');
    expect(report.problems.some((problem) => problem.code === 'UNAUTHORIZED')).toBe(true);
  });
});
