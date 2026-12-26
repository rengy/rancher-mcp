import type { RancherClient } from './client.js';
import { RancherError } from './errors.js';

interface Collection<T> {
  data?: T[];
  pagination?: { total?: number };
}

interface NormanSetting {
  id?: string;
  value?: string;
}

interface NormanUser {
  id?: string;
  username?: string;
  name?: string;
  displayName?: string;
}

interface NormanCluster {
  id?: string;
  name?: string;
  state?: string;
  nodeCount?: number;
  version?: { gitVersion?: string };
}

export interface ProbeReport {
  endpoint: string;
  baseUrl: string;
  apiPrefix: string;
  status: 'ok' | 'unauthenticated' | 'unreachable';
  serverVersion: string | null;
  user: { id: string; username: string; displayName?: string } | null;
  clusters: { total: number; active: number; scanned: number };
  latencyMs: number;
  capabilities: {
    norman: boolean;
    steve: boolean;
    metrics: boolean;
    logs: boolean;
  };
  problems: Array<{ code: string; message: string; hint?: string }>;
}

export async function probeEndpoint(client: RancherClient, options: { cluster?: string } = {}): Promise<ProbeReport> {
  const startedAt = Date.now();
  const problems: ProbeReport['problems'] = [];
  let serverVersion: string | null = null;
  let user: ProbeReport['user'] = null;
  let clustersTotal = 0;
  let clustersActive = 0;
  let clustersScanned = 0;
  let normanOk = false;
  let steveOk = false;
  let metricsOk = false;

  try {
    const setting = await client.getJson<NormanSetting>('/v3/settings/server-version');
    serverVersion = setting.data.value ?? null;
    normanOk = true;
  } catch (error) {
    problems.push(toProblem(error));
  }

  try {
    const users = await client.getJson<Collection<NormanUser>>('/v3/users?me=true');
    const first = users.data.data?.[0];
    if (first) {
      user = {
        id: first.id ?? '',
        username: first.username ?? first.name ?? '',
        ...(first.displayName ? { displayName: first.displayName } : {}),
      };
      normanOk = true;
    }
  } catch (error) {
    problems.push(toProblem(error));
  }

  try {
    const clusters = await client.getJson<Collection<NormanCluster>>('/v3/clusters', { query: { limit: 200 } });
    const items = clusters.data.data ?? [];
    clustersTotal = clusters.data.pagination?.total ?? items.length;
    clustersActive = items.filter((item) => item.state === 'active').length;
    clustersScanned = items.length;
    normanOk = true;
  } catch (error) {
    problems.push(toProblem(error));
  }

  if (options.cluster) {
    let clusterId = options.cluster;
    if (!clusterId.startsWith('c-')) {
      try {
        const resolved = await client.getJson<Collection<NormanCluster>>('/v3/clusters', {
          query: { name: clusterId, limit: 1 },
        });
        clusterId = resolved.data.data?.[0]?.id ?? clusterId;
      } catch {
        // Keep the configured value; the capability probe below will simply fail.
      }
    }
    try {
      await client.getJson(`/k8s/clusters/${encodeURIComponent(clusterId)}/v1/namespaces`, {
        query: { limit: 1 },
      });
      steveOk = true;
    } catch {
      // Capability probing must not fail the whole report.
    }
    try {
      await client.getJson(`/k8s/clusters/${encodeURIComponent(clusterId)}/v1/metrics.k8s.io.nodes`, {
        query: { limit: 1 },
      });
      metricsOk = true;
    } catch {
      // metrics-server is optional.
    }
  }

  const unauthorized = problems.some((problem) => problem.code === 'UNAUTHORIZED' || problem.code === 'FORBIDDEN');
  const reachable = serverVersion !== null || user !== null || clustersTotal > 0;
  const status: ProbeReport['status'] = unauthorized && !user ? 'unauthenticated' : reachable ? 'ok' : 'unreachable';

  return {
    endpoint: client.endpoint.name,
    baseUrl: client.endpoint.baseUrl,
    apiPrefix: await client.getApiPrefix(),
    status,
    serverVersion,
    user,
    clusters: { total: clustersTotal, active: clustersActive, scanned: clustersScanned },
    latencyMs: Date.now() - startedAt,
    capabilities: {
      norman: normanOk,
      steve: steveOk,
      metrics: metricsOk,
      logs: false,
    },
    problems,
  };
}

function toProblem(error: unknown): { code: string; message: string; hint?: string } {
  if (error instanceof RancherError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  return { code: 'UPSTREAM_ERROR', message: error instanceof Error ? error.message : String(error) };
}
