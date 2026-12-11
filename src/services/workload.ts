import type { EnvironmentResolver } from '../app.js';
import { mapLimit } from '../infra/async.js';
import { RancherError } from '../rancher/errors.js';
import { asArray, asNumber, asRecord, asString, type RawRecord } from '../rancher/projections.js';
import {
  ownerReference,
  podTemplateSpec,
  projectContainer,
  projectPod,
  projectWorkload,
  WORKLOAD_COLLECTIONS,
  type WorkloadKind,
  workloadScheduling,
} from '../rancher/runtime.js';
import type { InventoryService } from './inventory.js';

interface Collection {
  data?: unknown[];
  pagination?: { total?: number };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal ANSI escapes
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

export interface WorkloadScope {
  namespace?: string;
  project?: string;
  allNamespaces?: boolean;
}

export class WorkloadService {
  constructor(
    private readonly environments: EnvironmentResolver,
    private readonly inventory: InventoryService,
  ) {}

  private client(environment?: string) {
    return this.environments.client(this.environments.resolve(environment));
  }

  private async collection(
    clusterId: string,
    type: string,
    namespace: string | undefined,
    environment?: string,
  ): Promise<RawRecord[]> {
    const query: Record<string, string | number> = { limit: 1000 };
    if (namespace) query.filter = `metadata.namespace=${namespace}`;
    const response = await this.client(environment).getJson<Collection>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${type}`,
      { query },
    );
    return asArray(response.data.data).map(asRecord);
  }

  async listWorkloads(
    clusterId: string,
    kind: WorkloadKind,
    scope: WorkloadScope,
    environment?: string,
  ): Promise<RawRecord[]> {
    const { namespaces } = await this.inventory.scopeNamespaces(clusterId, scope, environment);
    const type = WORKLOAD_COLLECTIONS[kind];
    const lists = await mapLimit(namespaces, 6, (namespace) =>
      this.collection(clusterId, type, namespace, environment),
    );
    return lists.flat().map((raw) => projectWorkload(raw, kind));
  }

  async getWorkload(
    clusterId: string,
    namespace: string,
    kind: WorkloadKind,
    name: string,
    environment?: string,
    includePods = false,
    includeEvents = false,
  ): Promise<RawRecord> {
    const type = WORKLOAD_COLLECTIONS[kind];
    const response = await this.client(environment).getJson<RawRecord>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${type}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
    );
    const raw = asRecord(response.data);
    const spec = asRecord(raw.spec);
    const status = asRecord(raw.status);
    const podSpec = podTemplateSpec(raw, kind);
    const result: RawRecord = {
      ...projectWorkload(raw, kind),
      generation: asNumber(asRecord(raw.metadata).generation) ?? null,
      observedGeneration: status.observedGeneration ?? null,
      conditions: asArray(status.conditions).map((condition) => {
        const rec = asRecord(condition);
        return {
          type: asString(rec.type) ?? '',
          status: asString(rec.status) ?? '',
          reason: asString(rec.reason) ?? null,
          message: asString(rec.message) ?? null,
        };
      }),
      containers: asArray(podSpec.containers).map((container) => projectContainer(asRecord(container))),
      strategy: asString(asRecord(spec.strategy).type) ?? asString(asRecord(spec.updateStrategy).type) ?? null,
      selector: asRecord(spec.selector),
      scheduling: workloadScheduling(raw, kind),
    };
    if (includePods) result.pods = await this.podsForWorkload(clusterId, namespace, kind, name, environment);
    if (includeEvents) {
      result.events = await this.eventsFor(
        clusterId,
        namespace,
        name,
        environment,
        asString(asRecord(raw.metadata).uid),
      );
    }
    return result;
  }

  async listPods(
    clusterId: string,
    scope: WorkloadScope,
    filters: {
      workload?: string;
      node?: string;
      phase?: string;
      onlyUnhealthy?: boolean;
      nameContains?: string;
      labelSelector?: string;
    },
    environment?: string,
  ): Promise<RawRecord[]> {
    const { namespaces } = await this.inventory.scopeNamespaces(clusterId, scope, environment);
    const lists = await mapLimit(namespaces, 6, (namespace) =>
      this.collection(clusterId, 'pods', namespace, environment),
    );
    let pods = lists.flat();
    if (filters.workload) {
      const owners = await this.ownerIndex(clusterId, namespaces, filters.workload, environment);
      pods = pods.filter((pod) => owners.has(ownerReference(pod)?.name ?? ''));
    }
    if (filters.node) pods = pods.filter((pod) => asString(asRecord(pod.spec).nodeName) === filters.node);
    if (filters.phase) pods = pods.filter((pod) => asString(asRecord(pod.status).phase) === filters.phase);
    if (filters.nameContains) {
      const needle = filters.nameContains.toLowerCase();
      pods = pods.filter((pod) => (asString(asRecord(pod.metadata).name) ?? '').toLowerCase().includes(needle));
    }
    if (filters.labelSelector) {
      const labels = parseSelector(filters.labelSelector);
      pods = pods.filter((pod) => {
        const actual = asRecord(asRecord(pod.metadata).labels);
        return labels.every(([key, value]) => (value === undefined ? key in actual : actual[key] === value));
      });
    }
    let projected = pods.map((pod) => projectPod(pod));
    if (filters.onlyUnhealthy) projected = projected.filter(isUnhealthy);
    return projected;
  }

  async getPod(
    clusterId: string,
    namespace: string,
    name: string,
    environment?: string,
    options: { includeEvents?: boolean; includeMetrics?: boolean } = {},
  ): Promise<RawRecord> {
    const response = await this.client(environment).getJson<RawRecord>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
    );
    const raw = asRecord(response.data);
    const status = asRecord(raw.status);
    const spec = asRecord(raw.spec);
    const projected = projectPod(raw);
    const ready = projected.ready;
    const [readyCount, total] = typeof ready === 'string' ? ready.split('/').map(Number) : [0, 0];
    const pending = projected.phase === 'Pending' || ((total ?? 0) > 0 && (readyCount ?? 0) < (total ?? 0));
    const schedulingCondition = asArray(status.conditions)
      .map(asRecord)
      .find((condition) => condition.type === 'PodScheduled');
    const result: RawRecord = {
      ...projected,
      qosClass: asString(status.qosClass) ?? null,
      serviceAccount: asString(spec.serviceAccountName) ?? null,
      priorityClassName: asString(spec.priorityClassName) ?? null,
      conditions: asArray(status.conditions).map((condition) => {
        const rec = asRecord(condition);
        return {
          type: asString(rec.type) ?? '',
          status: asString(rec.status) ?? '',
          reason: asString(rec.reason) ?? null,
          message: asString(rec.message) ?? null,
        };
      }),
      scheduling: {
        scheduled: schedulingCondition ? schedulingCondition.status === 'True' : null,
        reason: asString(schedulingCondition?.reason) ?? null,
        message: asString(schedulingCondition?.message) ?? null,
        nominatedNodeName: asString(status.nominatedNodeName) ?? null,
      },
      initContainers: asArray(status.initContainerStatuses).map((container) => {
        const rec = asRecord(container);
        return {
          name: asString(rec.name) ?? '',
          ready: rec.ready === true,
          restartCount: typeof rec.restartCount === 'number' ? rec.restartCount : 0,
          state: Object.keys(asRecord(rec.state))[0] ?? 'unknown',
          reason:
            asString(asRecord(asRecord(rec.state).waiting).reason) ??
            asString(asRecord(asRecord(rec.state).terminated).reason) ??
            null,
        };
      }),
      volumes: asArray(spec.volumes).map((volume) => {
        const rec = asRecord(volume);
        const claim = asRecord(rec.persistentVolumeClaim);
        return { name: asString(rec.name) ?? '', pvc: asString(claim.claimName) ?? null };
      }),
    };
    if (options.includeEvents || pending) {
      result.events = await this.eventsFor(
        clusterId,
        namespace,
        name,
        environment,
        asString(asRecord(raw.metadata).uid),
      );
    }
    if (options.includeMetrics) {
      result.metrics = await this.podMetrics(clusterId, namespace, name, environment);
    }
    return result;
  }

  private async podsForWorkload(
    clusterId: string,
    namespace: string,
    kind: WorkloadKind,
    name: string,
    environment?: string,
  ): Promise<RawRecord[]> {
    const pods = await this.collection(clusterId, 'pods', namespace, environment);
    const owners = await this.ownerIndex(clusterId, [namespace], name, environment, kind);
    return pods.filter((pod) => owners.has(ownerReference(pod)?.name ?? '')).map((pod) => projectPod(pod));
  }

  private async ownerIndex(
    clusterId: string,
    namespaces: string[],
    workload: string,
    environment?: string,
    kind?: WorkloadKind,
  ): Promise<Set<string>> {
    const names = new Set<string>();
    for (const namespace of namespaces) {
      if (kind === 'cronjob' || !kind) {
        const jobs = await this.collection(clusterId, 'batch.jobs', namespace, environment);
        for (const job of jobs) {
          const owner = ownerReference(job);
          if (owner?.kind === 'CronJob' && owner.name === workload) {
            names.add(asString(asRecord(job.metadata).name) ?? '');
          }
        }
      }
      if (kind === 'deployment' || !kind) {
        const sets = await this.collection(clusterId, 'apps.replicasets', namespace, environment);
        for (const set of sets) {
          const owner = ownerReference(set);
          if (owner?.kind === 'Deployment' && owner.name === workload) {
            names.add(asString(asRecord(set.metadata).name) ?? '');
          }
        }
      }
      if (!kind || (kind !== 'deployment' && kind !== 'cronjob')) names.add(workload);
    }
    return names;
  }

  private async eventsFor(
    clusterId: string,
    namespace: string,
    name: string,
    environment?: string,
    uid?: string,
  ): Promise<RawRecord[]> {
    try {
      const response = await this.client(environment).getJson<Collection>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/events`,
        { query: { limit: 200, filter: `metadata.namespace=${namespace}` } },
      );
      const since = Date.now() - 30 * 60_000;
      return asArray(response.data.data)
        .map(asRecord)
        .filter((event) => {
          const involved = asRecord(event.involvedObject);
          if (uid && asString(involved.uid) && asString(involved.uid) !== uid) return false;
          const last = asString(event.lastTimestamp) ?? asString(event.eventTime);
          return (
            asString(involved.name) === name &&
            (last ? Date.parse(last) >= since : true) &&
            (event.type === 'Warning' || event.type === undefined)
          );
        })
        .sort(
          (left, right) =>
            Date.parse(asString(right.lastTimestamp) ?? '') - Date.parse(asString(left.lastTimestamp) ?? ''),
        )
        .slice(0, 5)
        .map((event) => ({
          type: asString(event.type) ?? null,
          reason: asString(event.reason) ?? null,
          count: typeof event.count === 'number' ? event.count : null,
          message: (asString(event.message) ?? '').slice(0, 300) || null,
          lastTimestamp: asString(event.lastTimestamp) ?? null,
        }));
    } catch {
      return [];
    }
  }

  private async podMetrics(
    clusterId: string,
    namespace: string,
    name: string,
    environment?: string,
  ): Promise<RawRecord | null> {
    try {
      const response = await this.client(environment).getJson<RawRecord>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/metrics.k8s.io.pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
        { timeoutMs: 3_000 },
      );
      const containers = asArray(asRecord(response.data).containers).map(asRecord);
      return { containers };
    } catch {
      return null;
    }
  }

  async getPodLogs(
    clusterId: string,
    namespace: string,
    pod: string,
    options: {
      container?: string;
      tailLines?: number;
      sinceSeconds?: number;
      previous?: boolean;
      timestamps?: boolean;
      grep?: string;
      contextLines?: number;
      maxBytes?: number;
    },
    environment?: string,
  ): Promise<RawRecord> {
    const client = this.client(environment);
    let container = options.container;
    let image: string | null = null;
    if (!container) {
      const podResponse = await client.getJson<RawRecord>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(pod)}`,
      );
      const containers = asArray(asRecord(asRecord(podResponse.data).spec).containers).map(asRecord);
      if (containers.length === 0) throw new RancherError('LOGS_UNAVAILABLE', `Pod ${pod} 没有容器`);
      container = asString(containers[0]?.name) ?? '';
      image = asString(containers[0]?.image) ?? null;
    }
    try {
      const response = await client.getText(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/log`,
        {
          query: {
            container,
            tailLines: options.tailLines ?? 500,
            ...(options.sinceSeconds ? { sinceSeconds: options.sinceSeconds } : {}),
            ...(options.previous ? { previous: 'true' } : {}),
            ...(options.timestamps ? { timestamps: 'true' } : {}),
          },
        },
      );
      let text = response.data.replace(ANSI_PATTERN, '');
      const originalBytes = Buffer.byteLength(text);
      let lines = text.split('\n');
      if (options.grep) {
        let regex: RegExp;
        try {
          regex = new RegExp(options.grep);
        } catch {
          throw new RancherError('INVALID_ARGUMENT', `grep 不是合法正则：${options.grep}`);
        }
        const context = Math.min(Math.max(options.contextLines ?? 0, 0), 5);
        const hits = new Set<number>();
        lines.forEach((line, index) => {
          if (regex.test(line)) {
            for (let offset = -context; offset <= context; offset += 1) {
              if (index + offset >= 0 && index + offset < lines.length) hits.add(index + offset);
            }
          }
        });
        lines = [...hits].sort((left, right) => left - right).map((index) => lines[index] ?? '');
        if (lines.length > 200) lines = lines.slice(0, 200);
      }
      text = lines.join('\n');
      const maxBytes = options.maxBytes ?? 262_144;
      if (Buffer.byteLength(text) > maxBytes) {
        text = text.slice(-maxBytes);
      }
      return {
        pod,
        container,
        image,
        text,
        truncated: Buffer.byteLength(text) < originalBytes,
        bytes: Buffer.byteLength(text),
        lines: text.split('\n').length,
        previous: options.previous === true,
      };
    } catch (error) {
      if (error instanceof RancherError && error.status === 400) {
        throw new RancherError('LOGS_UNAVAILABLE', `Pod 日志不可用：${error.message}`, {
          hint: '容器可能尚未启动；previous=true 需要存在上一实例',
        });
      }
      throw error;
    }
  }

  async listEvents(
    clusterId: string,
    scope: WorkloadScope,
    filters: { type?: string; sinceMinutes?: number; involvedName?: string; limit?: number },
    environment?: string,
  ): Promise<RawRecord[]> {
    const { namespaces } = await this.inventory.scopeNamespaces(clusterId, scope, environment);
    const lists = await mapLimit(namespaces, 6, (namespace) =>
      this.collection(clusterId, 'events', namespace, environment),
    );
    const since = Date.now() - (filters.sinceMinutes ?? 60) * 60_000;
    const all = lists
      .flat()
      .map(asRecord)
      .filter((event) => {
        const last = asString(event.lastTimestamp) ?? asString(event.eventTime) ?? asString(event.firstTimestamp);
        const type = asString(event.type);
        const involved = asString(asRecord(event.involvedObject).name);
        return (
          (type === undefined || filters.type === undefined || type === filters.type) &&
          (last ? Date.parse(last) >= since : true) &&
          (filters.involvedName === undefined || involved === filters.involvedName)
        );
      })
      .sort(
        (left, right) =>
          Date.parse(asString(right.lastTimestamp) ?? '') - Date.parse(asString(left.lastTimestamp) ?? ''),
      )
      .slice(0, filters.limit ?? 100)
      .map((event) => {
        const involved = asRecord(event.involvedObject);
        return {
          namespace: asString(asRecord(event.metadata).namespace) ?? null,
          type: asString(event.type) ?? null,
          reason: asString(event.reason) ?? null,
          message: (asString(event.message) ?? '').slice(0, 300) || null,
          count: asNumber(event.count) ?? 1,
          lastTimestamp: asString(event.lastTimestamp) ?? asString(event.eventTime) ?? null,
          object: {
            kind: asString(involved.kind) ?? null,
            name: asString(involved.name) ?? null,
          },
        };
      });
    return all;
  }
}

function isUnhealthy(pod: RawRecord): boolean {
  const [ready, total] = typeof pod.ready === 'string' ? pod.ready.split('/').map(Number) : [0, 0];
  const badWaiting = Array.isArray(pod.containers)
    ? pod.containers.some((container) =>
        [
          'CrashLoopBackOff',
          'ImagePullBackOff',
          'ErrImagePull',
          'CreateContainerConfigError',
          'CreateContainerError',
        ].includes(String(asRecord(container).reason ?? '')),
      )
    : false;
  const lastExit = asRecord(pod.lastTermination).exitCode;
  return (
    pod.phase !== 'Running' ||
    (ready ?? 0) < (total ?? 0) ||
    (typeof pod.restarts === 'number' && pod.restarts > 5) ||
    badWaiting ||
    (typeof lastExit === 'number' && lastExit !== 0)
  );
}

function parseSelector(selector: string): Array<[string, string | undefined]> {
  return selector
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const index = pair.indexOf('=');
      return index === -1 ? [pair, undefined] : [pair.slice(0, index), pair.slice(index + 1)];
    });
}

export function unsupportedKind(kind: string): RancherError {
  return new RancherError('UNSUPPORTED', `不支持的工作负载类型：${kind}`, {
    hint: '可选 deployment / statefulset / daemonset / job / cronjob',
  });
}
