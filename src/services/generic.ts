import type { EnvironmentResolver } from '../app.js';
import { RancherError } from '../rancher/errors.js';
import { asArray, asRecord, asString, type RawRecord } from '../rancher/projections.js';

const TYPES: Record<string, { type: string; clusterScoped: boolean }> = {
  service: { type: 'services', clusterScoped: false },
  services: { type: 'services', clusterScoped: false },
  ingress: { type: 'networking.k8s.io.ingresses', clusterScoped: false },
  ingresses: { type: 'networking.k8s.io.ingresses', clusterScoped: false },
  endpoint: { type: 'endpoints', clusterScoped: false },
  endpoints: { type: 'endpoints', clusterScoped: false },
  hpa: { type: 'autoscaling.horizontalpodautoscalers', clusterScoped: false },
  pvc: { type: 'persistentvolumeclaims', clusterScoped: false },
  resourcequota: { type: 'resourcequotas', clusterScoped: false },
  resourcequotas: { type: 'resourcequotas', clusterScoped: false },
  pdb: { type: 'policy.poddisruptionbudgets', clusterScoped: false },
  configmap: { type: 'configmaps', clusterScoped: false },
  configmaps: { type: 'configmaps', clusterScoped: false },
  networkpolicy: { type: 'networking.k8s.io.networkpolicies', clusterScoped: false },
  netpol: { type: 'networking.k8s.io.networkpolicies', clusterScoped: false },
  pv: { type: 'persistentvolumes', clusterScoped: true },
  persistentvolume: { type: 'persistentvolumes', clusterScoped: true },
  storageclass: { type: 'storage.k8s.io.storageclasses', clusterScoped: true },
};

interface Collection {
  data?: unknown[];
}

export class GenericService {
  constructor(private readonly environments: EnvironmentResolver) {}

  private resolve(resource: string) {
    if (resource.toLowerCase() === 'secret' || resource.toLowerCase() === 'secrets') {
      throw new RancherError('UNSUPPORTED', 'Secret 不在本服务范围内');
    }
    const found = TYPES[resource.toLowerCase()];
    if (!found) throw new RancherError('UNSUPPORTED', `不支持的资源类型：${resource}`);
    return found;
  }

  async list(
    clusterId: string,
    resource: string,
    options: { namespace?: string; clusterScoped?: boolean; limit?: number },
    environment?: string,
  ): Promise<RawRecord[]> {
    const found = this.resolve(resource);
    if (found.clusterScoped && options.clusterScoped !== true) {
      throw new RancherError('INVALID_ARGUMENT', `${resource} 是集群级资源，需要 clusterScoped=true`);
    }
    if (!found.clusterScoped && options.clusterScoped === true) {
      throw new RancherError('INVALID_ARGUMENT', `${resource} 是命名空间级资源，不能传 clusterScoped=true`);
    }
    const query: Record<string, string | number> = { limit: options.limit ?? 200 };
    if (!found.clusterScoped && options.namespace) query.filter = `metadata.namespace=${options.namespace}`;
    const response = await this.environments
      .client(this.environments.resolve(environment))
      .getJson<Collection>(`/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${found.type}`, { query });
    return asArray(response.data.data).map((item) => compact(asRecord(item)));
  }

  async get(
    clusterId: string,
    resource: string,
    namespace: string | undefined,
    name: string,
    options: { clusterScoped?: boolean; includeData?: boolean },
    environment?: string,
  ): Promise<RawRecord> {
    const found = this.resolve(resource);
    if (found.clusterScoped && options.clusterScoped !== true) {
      throw new RancherError('INVALID_ARGUMENT', `${resource} 是集群级资源，需要 clusterScoped=true`);
    }
    const path = found.clusterScoped
      ? `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${found.type}/${encodeURIComponent(name)}`
      : `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${found.type}/${encodeURIComponent(namespace ?? '')}/${encodeURIComponent(name)}`;
    const response = await this.environments.client(this.environments.resolve(environment)).getJson<RawRecord>(path);
    return detail(asRecord(response.data), resource, options.includeData === true);
  }
}

function compact(raw: RawRecord): RawRecord {
  const meta = asRecord(raw.metadata);
  return {
    name: asString(meta.name) ?? '',
    namespace: asString(meta.namespace) ?? null,
    kind: asString(raw.kind) ?? asString(raw.resourceType) ?? null,
    createdAt: asString(meta.creationTimestamp) ?? null,
    labels: asRecord(meta.labels),
  };
}

function detail(raw: RawRecord, resource: string, includeData: boolean): RawRecord {
  const meta = { ...asRecord(raw.metadata) };
  delete meta.managedFields;
  const result: RawRecord = {
    metadata: meta,
    kind: asString(raw.kind) ?? null,
    apiVersion: asString(raw.apiVersion) ?? null,
  };
  if (resource.toLowerCase() === 'configmap' || resource.toLowerCase() === 'configmaps') {
    const data = asRecord(raw.data);
    result.keys = Object.keys(data);
    if (includeData) result.data = data;
  } else {
    result.spec = raw.spec ?? null;
    result.status = raw.status ?? null;
  }
  return result;
}
