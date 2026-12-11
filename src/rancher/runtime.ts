import { asArray, asNumber, asRecord, asString, type RawRecord } from './projections.js';

export const WORKLOAD_KINDS = ['deployment', 'statefulset', 'daemonset', 'job', 'cronjob'] as const;
export type WorkloadKind = (typeof WORKLOAD_KINDS)[number];

export const WORKLOAD_COLLECTIONS: Record<WorkloadKind, string> = {
  deployment: 'apps.deployments',
  statefulset: 'apps.statefulsets',
  daemonset: 'apps.daemonsets',
  job: 'batch.jobs',
  cronjob: 'batch.cronjobs',
};

function imageList(raw: RawRecord): string[] {
  const kind = (asString(raw.kind) as WorkloadKind | undefined) ?? 'deployment';
  const podSpec = podTemplateSpec(raw, kind);
  return asArray(podSpec.containers)
    .map(asRecord)
    .map((container) => asString(container.image))
    .filter((image): image is string => Boolean(image));
}

export function podTemplateSpec(raw: RawRecord, kind: WorkloadKind): RawRecord {
  const spec = asRecord(raw.spec);
  if (kind === 'cronjob') {
    const jobSpec = asRecord(asRecord(spec.jobTemplate).spec);
    return asRecord(asRecord(jobSpec.template).spec);
  }
  return asRecord(asRecord(spec.template).spec);
}

function conditionBoolean(raw: RawRecord, type: string): boolean | null {
  const condition = asArray(asRecord(raw.status).conditions)
    .map(asRecord)
    .find((item) => item.type === type);
  if (!condition) return null;
  return condition.status === 'True';
}

function base(raw: RawRecord, kind: WorkloadKind): RawRecord {
  const meta = asRecord(raw.metadata);
  const created = asString(meta.creationTimestamp);
  return {
    namespace: asString(meta.namespace) ?? '',
    name: asString(meta.name) ?? '',
    kind,
    labels: asRecord(meta.labels),
    images: imageList(raw),
    createdAt: created ?? null,
    ageSeconds: created ? Math.max(0, Math.floor((Date.now() - Date.parse(created)) / 1000)) : null,
  };
}

export function projectWorkload(raw: RawRecord, kind: WorkloadKind): RawRecord {
  const status = asRecord(raw.status);
  const spec = asRecord(raw.spec);
  const baseFields = base(raw, kind);
  if (kind === 'cronjob') {
    return {
      ...baseFields,
      ...(spec.suspend === true ? { suspend: true } : {}),
      active: asArray(status.active).length,
      lastScheduleTime: asString(status.lastScheduleTime) ?? null,
      lastSuccessfulTime: asString(status.lastSuccessfulTime) ?? null,
    };
  }
  const desired =
    kind === 'daemonset'
      ? (asNumber(status.desiredNumberScheduled) ?? 0)
      : kind === 'job'
        ? (asNumber(spec.completions) ?? 1)
        : (asNumber(spec.replicas) ?? 0);
  const ready =
    kind === 'daemonset'
      ? (asNumber(status.numberReady) ?? 0)
      : kind === 'job'
        ? (asNumber(status.succeeded) ?? 0)
        : (asNumber(status.readyReplicas) ?? 0);
  const updated =
    kind === 'daemonset' ? (asNumber(status.updatedNumberScheduled) ?? 0) : (asNumber(status.updatedReplicas) ?? 0);
  const available =
    kind === 'daemonset' ? (asNumber(status.numberAvailable) ?? 0) : (asNumber(status.availableReplicas) ?? 0);
  const unavailable =
    kind === 'daemonset' ? (asNumber(status.numberUnavailable) ?? 0) : (asNumber(status.unavailableReplicas) ?? 0);
  const result: RawRecord = {
    ...baseFields,
    ready,
    desired,
    updated,
    available,
    unavailable,
    conditions: {
      available: conditionBoolean(raw, 'Available') ?? conditionBoolean(raw, 'Ready'),
      progressing: conditionBoolean(raw, 'Progressing'),
    },
  };
  if (kind === 'job') {
    result.succeeded = asNumber(status.succeeded) ?? 0;
    result.failed = asNumber(status.failed) ?? 0;
    result.active = asNumber(status.active) ?? 0;
  }
  return result;
}

export function ownerReference(raw: RawRecord): { kind: string; name: string } | null {
  const owners = asArray(asRecord(raw.metadata).ownerReferences).map(asRecord);
  const first = owners[0];
  if (!first) return null;
  const kind = asString(first.kind);
  const name = asString(first.name);
  return kind && name ? { kind, name } : null;
}

export function projectPod(raw: RawRecord, owner = ownerReference(raw)): RawRecord {
  const meta = asRecord(raw.metadata);
  const status = asRecord(raw.status);
  const spec = asRecord(raw.spec);
  const containers = asArray(status.containerStatuses).map(asRecord);
  const readyCount = containers.filter((container) => container.ready === true).length;
  const restarts = containers.reduce((sum, container) => sum + (asNumber(container.restartCount) ?? 0), 0);
  const lastTermination = containers
    .map((container) => asRecord(asRecord(container.lastState).terminated))
    .find((terminated) => Object.keys(terminated).length > 0);
  const created = asString(meta.creationTimestamp);
  return {
    namespace: asString(meta.namespace) ?? '',
    name: asString(meta.name) ?? '',
    phase: asString(status.phase) ?? 'Unknown',
    ready: `${readyCount}/${containers.length || asArray(asRecord(spec).containers).length}`,
    restarts,
    node: asString(spec.nodeName) ?? null,
    podIp: asString(status.podIP) ?? null,
    owner,
    lastTermination: lastTermination
      ? {
          exitCode: asNumber(lastTermination.exitCode) ?? null,
          reason: asString(lastTermination.reason) ?? null,
        }
      : null,
    containers: containers.map((container) => ({
      name: asString(container.name) ?? '',
      ready: container.ready === true,
      restartCount: asNumber(container.restartCount) ?? 0,
      state: Object.keys(asRecord(container.state))[0] ?? 'unknown',
      reason:
        asString(asRecord(asRecord(container.state).waiting).reason) ??
        asString(asRecord(asRecord(container.state).terminated).reason) ??
        null,
    })),
    createdAt: created ?? null,
    ageSeconds: created ? Math.max(0, Math.floor((Date.now() - Date.parse(created)) / 1000)) : null,
  };
}

export function projectContainer(container: RawRecord): RawRecord {
  const resources = asRecord(container.resources);
  const probes = asRecord(container.livenessProbe ? { liveness: container.livenessProbe } : {});
  if (container.readinessProbe) probes.readiness = container.readinessProbe;
  return {
    name: asString(container.name) ?? '',
    image: asString(container.image) ?? '',
    resources: {
      requests: asRecord(resources.requests),
      limits: asRecord(resources.limits),
    },
    ports: asArray(container.ports).map((port) => {
      const rec = asRecord(port);
      return { name: asString(rec.name) ?? null, containerPort: asNumber(rec.containerPort) ?? null };
    }),
    probes: Object.fromEntries(
      Object.entries(probes).map(([key, value]) => {
        const probe = asRecord(value);
        return [
          key,
          {
            timeoutSeconds: asNumber(probe.timeoutSeconds) ?? null,
            periodSeconds: asNumber(probe.periodSeconds) ?? null,
            failureThreshold: asNumber(probe.failureThreshold) ?? null,
          },
        ];
      }),
    ),
  };
}

export function workloadScheduling(raw: RawRecord, kind: WorkloadKind = 'deployment'): RawRecord {
  const podSpec = podTemplateSpec(raw, kind);
  const affinity = asRecord(podSpec.affinity);
  const nodeAffinity = asRecord(affinity.nodeAffinity);
  const podAntiAffinity = asRecord(affinity.podAntiAffinity);
  const required = asArray(podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution);
  const preferred = asArray(podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution);
  return {
    nodeSelector: asRecord(podSpec.nodeSelector),
    tolerations: asArray(podSpec.tolerations).map(asRecord),
    affinity: {
      requiredAntiAffinity: required.length,
      preferredAntiAffinity: preferred.length,
      topologyKeys: required
        .map((item) => asString(asRecord(asRecord(item).topologyKey)))
        .filter((key): key is string => Boolean(key)),
      hasNodeAffinity: Object.keys(nodeAffinity).length > 0,
    },
    topologySpread: asArray(podSpec.topologySpreadConstraints).map(asRecord),
  };
}
