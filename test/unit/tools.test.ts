import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/config/schema.js';
import { TOOLSETS } from '../../src/config/schema.js';
import { selectTools, toolManifest } from '../../src/tools/registry.js';

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    transport: 'stdio',
    mode: 'read-only',
    toolsets: [...TOOLSETS],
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
    ...overrides,
  };
}

describe('tool registry', () => {
  it('registers all read-only tools in read-only mode', () => {
    expect(selectTools(config()).map((tool) => tool.name)).toEqual([
      'rancher_list_environments',
      'rancher_probe_environment',
      'rancher_list_clusters',
      'rancher_get_cluster',
      'rancher_list_projects',
      'rancher_get_project',
      'rancher_list_namespaces',
      'rancher_get_namespace',
      'rancher_list_nodes',
      'rancher_list_workloads',
      'rancher_get_workload',
      'rancher_list_pods',
      'rancher_get_pod',
      'rancher_get_pod_logs',
      'rancher_list_events',
      'rancher_diagnose_workload',
      'rancher_list_operations',
      'rancher_get_operation',
      'rancher_list_resources',
      'rancher_get_resource',
    ]);
  });

  it('filters by toolset', () => {
    expect(selectTools(config({ toolsets: ['inventory'] }))).toHaveLength(7);
    expect(selectTools(config({ toolsets: ['workloads'] }))).toHaveLength(2);
    expect(selectTools(config({ toolsets: ['pods'] }))).toHaveLength(3);
    expect(selectTools(config({ toolsets: ['diagnose'] }))).toHaveLength(4);
    expect(selectTools(config({ toolsets: ['generic'] }))).toHaveLength(2);
  });

  it('registers write tools only in standard mode', () => {
    const standard = config({ mode: 'standard' });
    expect(selectTools(standard)).toHaveLength(22);
    expect(selectTools(standard).map((tool) => tool.name)).toContain('rancher_restart_workload');
    expect(selectTools(standard).map((tool) => tool.name)).toContain('rancher_scale_workload');
    expect(selectTools(config({ mode: 'read-only' })).map((tool) => tool.name)).not.toContain(
      'rancher_restart_workload',
    );
  });

  it('exposes a stable manifest', () => {
    const manifest = toolManifest(config());
    expect(manifest).toHaveLength(20);
    expect(manifest[0]?.description).toBe('列出已配置的 Rancher 端点。');
  });
});
