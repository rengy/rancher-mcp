import { parseBytes, parseCpuMilli, percentOf } from './quantities.js';

export type RawRecord = Record<string, unknown>;

export function asRecord(value: unknown): RawRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as RawRecord) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function quantity(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

function stripType(value: unknown): RawRecord {
  const record = { ...asRecord(value) };
  delete record.type;
  return record;
}

export function projectCluster(raw: RawRecord): RawRecord {
  const allocatable = asRecord(raw.allocatable);
  const requested = asRecord(raw.requested);
  const version = asRecord(raw.version);
  const cpuPercent = percentOf(requested.cpu, allocatable.cpu);
  const memoryPercent = percentOf(requested.memory, allocatable.memory);
  const provider = asString(raw.provider);
  return {
    id: asString(raw.id) ?? '',
    name: asString(raw.name) ?? '',
    state: asString(raw.state) ?? 'unknown',
    transitioning: raw.transitioning === true,
    kubernetesVersion: asString(version.gitVersion) ?? null,
    ...(provider ? { provider } : {}),
    nodeCount: asNumber(raw.nodeCount) ?? null,
    cpu: {
      allocatable: quantity(allocatable.cpu) ?? null,
      requested: quantity(requested.cpu) ?? null,
      percent: cpuPercent,
    },
    memory: {
      allocatable: quantity(allocatable.memory) ?? null,
      requested: quantity(requested.memory) ?? null,
      percent: memoryPercent,
    },
    createdAt: asString(raw.created) ?? null,
  };
}

export function projectConditions(raw: unknown): RawRecord[] {
  return asArray(raw).map((item) => {
    const rec = asRecord(item);
    return {
      type: asString(rec.type) ?? '',
      status: asString(rec.status) ?? '',
      ...(asString(rec.lastUpdateTime) ? { lastUpdateTime: asString(rec.lastUpdateTime) } : {}),
      ...(asString(rec.message) ? { message: asString(rec.message) } : {}),
    };
  });
}

export function projectProject(raw: RawRecord, namespaceCount: number, accessible = true): RawRecord {
  const quota = asRecord(asRecord(raw.resourceQuota).limit);
  const name = asString(raw.name);
  return {
    id: asString(raw.id) ?? '',
    name: accessible ? (name ?? null) : null,
    state: accessible ? (asString(raw.state) ?? 'unknown') : 'unknown',
    namespaceCount,
    accessible,
    ...(Object.keys(quota).length > 0 ? { resourceQuota: { limit: stripType(quota) } } : {}),
    createdAt: asString(raw.created) ?? null,
  };
}

export interface ProjectRef {
  id: string;
  shortId: string;
}

export function projectRef(clusterId: string, namespace: RawRecord): ProjectRef | null {
  const meta = asRecord(namespace.metadata);
  const annotations = asRecord(meta.annotations);
  const labels = asRecord(meta.labels);
  const full = asString(annotations['field.cattle.io/projectId']);
  const short = asString(labels['field.cattle.io/projectId']);
  if (full) {
    const shortId = full.includes(':') ? full.slice(full.indexOf(':') + 1) : full;
    return { id: `${clusterId}:${shortId}`, shortId };
  }
  if (short) return { id: `${clusterId}:${short}`, shortId: short };
  return null;
}

function parseQuotaAnnotation(value: unknown): RawRecord | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    const limit = asRecord(asRecord(parsed).limit);
    return Object.keys(limit).length > 0 ? stripType(limit) : undefined;
  } catch {
    return undefined;
  }
}

export function projectNamespace(raw: RawRecord, clusterId: string, projectName?: string): RawRecord {
  const meta = asRecord(raw.metadata);
  const annotations = asRecord(meta.annotations);
  const ref = projectRef(clusterId, raw);
  const quota = parseQuotaAnnotation(annotations['field.cattle.io/resourceQuota']);
  return {
    name: asString(meta.name) ?? '',
    projectId: ref?.id ?? null,
    projectName: projectName ?? null,
    state: asString(raw.status ? asRecord(raw.status).phase : undefined) ?? 'unknown',
    createdAt: asString(meta.creationTimestamp) ?? null,
    ...(quota ? { quota } : {}),
  };
}

export function projectNode(raw: RawRecord): RawRecord {
  const meta = asRecord(raw.metadata);
  const status = asRecord(raw.status);
  const spec = asRecord(raw.spec);
  const labels = asRecord(meta.labels);
  const conditions = asArray(status.conditions).map(asRecord);
  const ready = conditions.some((condition) => condition.type === 'Ready' && condition.status === 'True');
  const pressures = conditions
    .filter(
      (condition) =>
        ['MemoryPressure', 'DiskPressure', 'PIDPressure', 'NetworkUnavailable'].includes(
          asString(condition.type) ?? '',
        ) && condition.status === 'True',
    )
    .map((condition) => asString(condition.type) ?? '');
  const roles = Object.keys(labels)
    .filter((key) => key.startsWith('node-role.kubernetes.io/'))
    .map((key) => key.slice('node-role.kubernetes.io/'.length))
    .filter(Boolean);
  const nodeInfo = asRecord(status.nodeInfo);
  const addresses = asArray(status.addresses).map(asRecord);
  const internalIp = addresses.find((address) => address.type === 'InternalIP')?.address;
  const capacity = asRecord(status.capacity);
  const allocatable = asRecord(status.allocatable);
  return {
    name: asString(meta.name) ?? '',
    ready,
    roles: roles.length > 0 ? roles : ['worker'],
    architecture: asString(nodeInfo.architecture) ?? null,
    os: asString(nodeInfo.operatingSystem) ?? null,
    pressures,
    unschedulable: spec.unschedulable === true,
    internalIp: asString(internalIp) ?? null,
    kubeletVersion: asString(nodeInfo.kubeletVersion) ?? null,
    capacity: {
      cpu: quantity(capacity.cpu) ?? null,
      memory: quantity(capacity.memory) ?? null,
      pods: quantity(capacity.pods) ?? null,
    },
    allocatable: {
      cpu: quantity(allocatable.cpu) ?? null,
      memory: quantity(allocatable.memory) ?? null,
      pods: quantity(allocatable.pods) ?? null,
    },
    createdAt: asString(meta.creationTimestamp) ?? null,
  };
}

export function quotaUsage(used: RawRecord, hard: RawRecord): RawRecord {
  const result: RawRecord = {};
  for (const [key, hardValue] of Object.entries(hard)) {
    if (key === 'type') continue;
    const usedValue = used[key];
    const isCpu = key.endsWith('cpu');
    const percent = isCpu ? cpuPercent(usedValue, hardValue) : memoryOrCountPercent(usedValue, hardValue);
    result[key] = {
      hard: hardValue,
      used: usedValue ?? null,
      percent,
    };
  }
  return result;
}

function cpuPercent(used: unknown, hard: unknown): number | null {
  const u = parseCpuMilli(used);
  const h = parseCpuMilli(hard);
  if (u === null || h === null || h <= 0) return null;
  return Math.round((u / h) * 1000) / 10;
}

function memoryOrCountPercent(used: unknown, hard: unknown): number | null {
  const u = parseBytes(used);
  const h = parseBytes(hard);
  if (u === null || h === null || h <= 0) return null;
  return Math.round((u / h) * 1000) / 10;
}
