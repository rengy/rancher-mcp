import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';

const baseEnv = {
  RANCHER_MCP_BASE_URL: 'https://rancher.example.com',
  RANCHER_MCP_TOKEN: 'token-abc:def',
} as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('parses the default endpoint', () => {
    const loaded = loadConfig({}, baseEnv);
    expect(loaded.problems).toEqual([]);
    expect(loaded.config.endpoints).toHaveLength(1);
    expect(loaded.config.endpoints[0]?.name).toBe('default');
    expect(loaded.config.defaultEndpoint).toBe('default');
    expect(loaded.config.endpoints[0]?.token).toBe('token-abc:def');
  });

  it('parses custom endpoints and selects the requested default', () => {
    const loaded = loadConfig(
      { env: 'prod' },
      {
        ...baseEnv,
        RANCHER_MCP_PROD_BASE_URL: 'https://rancher-prod.example.com',
        RANCHER_MCP_PROD_TOKEN: 'token-prod:secret',
      },
    );
    expect(loaded.problems).toEqual([]);
    expect(loaded.config.endpoints.map((endpoint) => endpoint.name).sort()).toEqual(['default', 'prod']);
    expect(loaded.config.defaultEndpoint).toBe('prod');
  });

  it('prefers the endpoint named default when several exist', () => {
    const loaded = loadConfig(
      {},
      {
        ...baseEnv,
        RANCHER_MCP_PROD_BASE_URL: 'https://rancher-prod.example.com',
        RANCHER_MCP_PROD_TOKEN: 'token-prod:secret',
      },
    );
    expect(loaded.problems).toEqual([]);
    expect(loaded.config.defaultEndpoint).toBe('default');
  });

  it('requires a default endpoint when several non-default endpoints exist', () => {
    const loaded = loadConfig(
      {},
      {
        RANCHER_MCP_PROD_BASE_URL: 'https://rancher-prod.example.com',
        RANCHER_MCP_PROD_TOKEN: 'token-prod:secret',
        RANCHER_MCP_TEST_BASE_URL: 'https://rancher-test.example.com',
        RANCHER_MCP_TEST_TOKEN: 'token-test:secret',
      },
    );
    expect(loaded.problems.map((problem) => problem.code)).toContain('ENV_REQUIRED');
  });

  it('reports a missing token', () => {
    const loaded = loadConfig({}, { RANCHER_MCP_BASE_URL: 'https://rancher.example.com' } as NodeJS.ProcessEnv);
    expect(loaded.problems.map((problem) => problem.code)).toContain('MISSING_TOKEN');
  });

  it('applies CLI overrides', () => {
    const loaded = loadConfig({ mode: 'standard', toolsets: ['discovery'], concurrency: 2 }, baseEnv);
    expect(loaded.config.mode).toBe('standard');
    expect(loaded.config.toolsets).toEqual(['discovery']);
    expect(loaded.config.endpoints[0]?.concurrency).toBe(2);
  });

  it('rejects non-https remote endpoints', () => {
    const loaded = loadConfig({}, {
      RANCHER_MCP_BASE_URL: 'http://rancher.example.com',
      RANCHER_MCP_TOKEN: 'token-abc:def',
    } as NodeJS.ProcessEnv);
    expect(loaded.problems.map((problem) => problem.code)).toContain('INVALID_URL');
  });

  it('lets the environment override a file token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rancher-mcp-'));
    const config = join(dir, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({
        endpoints: { default: { baseUrl: 'https://rancher.example.com', token: 'token-file:secret' } },
      }),
    );
    const loaded = loadConfig({ config }, { RANCHER_MCP_TOKEN: 'token-env:secret' } as NodeJS.ProcessEnv);
    expect(loaded.problems).toEqual([]);
    expect(loaded.config.endpoints[0]?.token).toBe('token-env:secret');
  });

  it('reports an unreadable token file instead of throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rancher-mcp-'));
    const config = join(dir, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({
        endpoints: {
          default: { baseUrl: 'https://rancher.example.com', tokenFile: dir },
        },
      }),
    );
    const loaded = loadConfig({ config }, {} as NodeJS.ProcessEnv);
    expect(loaded.problems.map((problem) => problem.code)).toContain('MISSING_TOKEN');
  });

  it('filters endpoints before validating tokens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rancher-mcp-'));
    const config = join(dir, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({
        endpoints: {
          good: { baseUrl: 'https://good.example.com', token: 'token-good:secret' },
          bad: { baseUrl: 'https://bad.example.com' },
        },
      }),
    );
    const loaded = loadConfig({ config }, { RANCHER_MCP_ENVIRONMENTS: 'good' } as NodeJS.ProcessEnv);
    expect(loaded.config.endpoints.map((endpoint) => endpoint.name)).toEqual(['good']);
    expect(loaded.problems).toEqual([]);
  });

  it('resolves the default endpoint through an alias', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rancher-mcp-'));
    const config = join(dir, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({
        endpoints: {
          prod: { baseUrl: 'https://prod.example.com', token: 'token-prod:secret', aliases: ['PROD-ALIAS'] },
        },
      }),
    );
    const loaded = loadConfig({ config, env: 'PROD-ALIAS' }, {} as NodeJS.ProcessEnv);
    expect(loaded.problems).toEqual([]);
    expect(loaded.config.defaultEndpoint).toBe('prod');
  });

  it('keeps the API version exposed by the base URL', () => {
    for (const [input, expected] of [
      ['https://rancher.example.com/v3', { baseUrl: 'https://rancher.example.com', apiPrefix: '/v3' }],
      ['https://rancher.example.com/v3/', { baseUrl: 'https://rancher.example.com', apiPrefix: '/v3' }],
      ['https://rancher.example.com/v4', { baseUrl: 'https://rancher.example.com', apiPrefix: '/v4' }],
      ['https://rancher.example.com/v5', { baseUrl: 'https://rancher.example.com', apiPrefix: '/v5' }],
      ['https://rancher.example.com/v16', { baseUrl: 'https://rancher.example.com', apiPrefix: '/v16' }],
      ['https://rancher.example.com/proxy/v4', { baseUrl: 'https://rancher.example.com/proxy', apiPrefix: '/v4' }],
      ['https://rancher.example.com/v3-beta', { baseUrl: 'https://rancher.example.com/v3-beta', apiPrefix: '/v3' }],
    ] as const) {
      const loaded = loadConfig({}, {
        RANCHER_MCP_BASE_URL: input,
        RANCHER_MCP_TOKEN: 'token-abc:def',
      } as NodeJS.ProcessEnv);
      expect(loaded.problems).toEqual([]);
      expect(loaded.config.endpoints[0]?.baseUrl).toBe(expected.baseUrl);
      expect(loaded.config.endpoints[0]?.apiPrefix).toBe(expected.apiPrefix);
    }
  });
});
