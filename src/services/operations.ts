import type { EnvironmentResolver } from '../app.js';
import { RancherError } from '../rancher/errors.js';
import { asArray, asNumber, asRecord, asString, type RawRecord } from '../rancher/projections.js';

interface Collection {
  data?: unknown[];
  pagination?: { total?: number };
}

export class OperationsService {
  constructor(private readonly environments: EnvironmentResolver) {}

  private client(environment?: string) {
    return this.environments.client(this.environments.resolve(environment));
  }

  async list(
    clusterId: string,
    filters: { namespace?: string; action?: string; onlyFailed?: boolean; sinceMinutes?: number; limit?: number },
    environment?: string,
  ): Promise<RawRecord[]> {
    const query: Record<string, string | number> = { limit: 200 };
    if (filters.namespace) query.filter = `metadata.namespace=${filters.namespace}`;
    const response = await this.client(environment).getJson<Collection>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/catalog.cattle.io.operations`,
      { query },
    );
    const since = Date.now() - (filters.sinceMinutes ?? 1440) * 60_000;
    return asArray(response.data.data)
      .map(asRecord)
      .filter((operation) => {
        const status = asRecord(operation.status);
        const action = asString(status.action);
        const created = asString(asRecord(operation.metadata).creationTimestamp);
        const failed = asArray(status.conditions)
          .map(asRecord)
          .some((condition) => condition.error === true || condition.type === 'Stalled');
        return (
          (!filters.action || filters.action === 'any' || action === filters.action) &&
          (!filters.onlyFailed || failed) &&
          (!created || Date.parse(created) >= since)
        );
      })
      .slice(0, filters.limit ?? 100)
      .map((operation) => this.project(operation));
  }

  async get(
    clusterId: string,
    namespace: string,
    name: string,
    includeLogs: boolean,
    environment?: string,
  ): Promise<RawRecord> {
    const client = this.client(environment);
    const response = await client.getJson<RawRecord>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/catalog.cattle.io.operations/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
    );
    const operation = asRecord(response.data);
    const projected = this.project(operation);
    projected.conditions = asArray(asRecord(operation.status).conditions).map((condition) => {
      const rec = asRecord(condition);
      return {
        type: asString(rec.type) ?? '',
        status: asString(rec.status) ?? '',
        error: rec.error === true,
        reason: asString(rec.reason) ?? null,
        message: asString(rec.message) ?? null,
      };
    });
    if (includeLogs) {
      const link = asString(asRecord(operation.links).logs);
      if (link) {
        try {
          const path = link.startsWith('http') ? new URL(link).pathname + new URL(link).search : link;
          const logs = await client.getText(path);
          projected.logs = logs.data.slice(-65_536);
          projected.logsTruncated = logs.data.length > 65_536;
        } catch (error) {
          projected.logs = null;
          projected.logsError = error instanceof Error ? error.message : String(error);
        }
      }
    }
    return projected;
  }

  private project(operation: RawRecord): RawRecord {
    const meta = asRecord(operation.metadata);
    const status = asRecord(operation.status);
    const conditions = asArray(status.conditions).map(asRecord);
    const stalled = conditions.find((condition) => condition.type === 'Stalled');
    const command = maskCommandList(asArray(status.command).map(String));
    const chart = extractChart(command);
    return {
      namespace: asString(meta.namespace) ?? '',
      name: asString(meta.name) ?? '',
      action: asString(status.action) ?? null,
      releaseName: asString(status.releaseName) ?? null,
      createdAt: asString(meta.creationTimestamp) ?? null,
      stalled: stalled?.status === 'True',
      error: stalled?.error === true,
      message: asString(stalled?.message) ?? null,
      chart: chart?.name ?? null,
      version: chart?.version ?? null,
      podName: asString(status.podName) ?? null,
      podNamespace: asString(status.podNamespace) ?? null,
      command,
    };
  }
}

function maskCommandList(command: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < command.length; index += 1) {
    const value = command[index] ?? '';
    if ((value === '--set' || value === '--set-string') && command[index + 1]?.includes('=')) {
      const pair = command[index + 1] ?? '';
      const eq = pair.indexOf('=');
      result.push(eq === -1 ? value : `${value} ${pair.slice(0, eq)}=***`);
      index += 1;
    } else {
      result.push(maskCommand(value));
    }
  }
  return result;
}

function maskCommand(value: string): string {
  if (value.startsWith('--set=') || value.startsWith('--set-string=')) {
    const index = value.indexOf('=');
    const rest = value.slice(index + 1);
    const eq = rest.indexOf('=');
    return eq === -1 ? value : `${value.slice(0, index + 1)}${rest.slice(0, eq)}=***`;
  }
  return value;
}

function extractChart(command: string[]): { name: string; version: string } | null {
  const chartIndex = command.findIndex((item) => item === '--version');
  const chart = command.find((item) => item.includes('/') && !item.startsWith('--'));
  if (!chart) return null;
  return {
    name: chart.split('/').pop() ?? chart,
    version: chartIndex >= 0 ? (command[chartIndex + 1] ?? '') : '',
  };
}

export function operationLogPreview(logs: string | null): string | null {
  if (!logs) return null;
  const line = logs
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith('Error:') || item.startsWith('error:'));
  return line?.slice(0, 300) ?? null;
}

export function operationNotFound(name: string): RancherError {
  return new RancherError('RESOURCE_NOT_FOUND', `操作记录不存在：${name}`);
}

export const operationNumber = asNumber;
