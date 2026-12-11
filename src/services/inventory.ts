import type { EnvironmentResolver } from '../app.js';
import type { AppConfig } from '../config/schema.js';
import { TtlCache } from '../infra/cache.js';
import type { Logger } from '../infra/logger.js';
import { RancherError } from '../rancher/errors.js';
import {
  asArray,
  asRecord,
  asString,
  projectCluster,
  projectConditions,
  projectNamespace,
  projectNode,
  projectProject,
  projectRef,
  quotaUsage,
  type RawRecord,
} from '../rancher/projections.js';

interface Collection {
  data?: unknown[];
  pagination?: { total?: number };
}

export interface ResolvedCluster {
  clusterId: string;
  cluster: RawRecord;
}

export class InventoryService {
  private readonly cache: TtlCache<string, unknown>;

  constructor(
    private readonly environments: EnvironmentResolver,
    config: AppConfig,
    private readonly logger: Logger,
  ) {
    this.cache = new TtlCache<string, unknown>(config.cache.ttlMs, config.cache.maxEntries);
  }

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit) return Promise.resolve(hit.value as T);
    return load().then((value) => {
      this.cache.set(key, value);
      return value;
    });
  }

  private endpointClient(environment?: string) {
    const endpoint = this.environments.resolve(environment);
    return { endpoint, client: this.environments.client(endpoint) };
  }

  async listClusters(environment?: string): Promise<RawRecord[]> {
    const { endpoint, client } = this.endpointClient(environment);
    const key = `${endpoint.name}|clusters`;
    return this.cached(key, async () => {
      const response = await client.getJson<Collection>('/v3/clusters', { query: { limit: 500 } });
      return asArray(response.data.data).map(asRecord);
    });
  }

  async resolveCluster(identifier: string, environment?: string): Promise<ResolvedCluster> {
    const clusters = await this.listClusters(environment);
    const exactId = clusters.find((cluster) => asString(cluster.id) === identifier);
    if (exactId) return this.toResolved(exactId);
    const matches = clusters.filter(
      (cluster) => (asString(cluster.name) ?? '').toLowerCase() === identifier.toLowerCase(),
    );
    if (matches.length === 0) {
      throw new RancherError('CLUSTER_NOT_FOUND', `集群不存在：${identifier}`, {
        hint: `可选：${clusters
          .slice(0, 8)
          .map((cluster) => `${asString(cluster.name) ?? '?'}(${asString(cluster.id) ?? '?'})`)
          .join(', ')}`,
      });
    }
    if (matches.length > 1) {
      throw new RancherError('CLUSTER_AMBIGUOUS', `集群名不唯一：${identifier}`, {
        hint: `请改用 id：${matches.map((cluster) => asString(cluster.id)).join(', ')}`,
      });
    }
    const cluster = matches[0];
    if (!cluster) throw new RancherError('CLUSTER_NOT_FOUND', `集群不存在：${identifier}`);
    return this.toResolved(cluster);
  }

  private toResolved(cluster: RawRecord): ResolvedCluster {
    return {
      clusterId: asString(cluster.id) ?? '',
      cluster,
    };
  }

  async listNamespacesRaw(clusterId: string, environment?: string): Promise<RawRecord[]> {
    const { endpoint, client } = this.endpointClient(environment);
    const key = `${endpoint.name}|${clusterId}|namespaces`;
    return this.cached(key, async () => {
      const response = await client.getJson<Collection>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/namespaces`,
        { query: { limit: 1000 } },
      );
      return asArray(response.data.data).map(asRecord);
    });
  }

  async listProjectsRaw(clusterId: string, environment?: string): Promise<RawRecord[]> {
    const { endpoint, client } = this.endpointClient(environment);
    const key = `${endpoint.name}|${clusterId}|projects`;
    return this.cached(key, async () => {
      try {
        const response = await client.getJson<Collection>(`/v3/clusters/${encodeURIComponent(clusterId)}/projects`, {
          query: { limit: 500 },
        });
        return asArray(response.data.data).map(asRecord);
      } catch (error) {
        if (error instanceof RancherError && error.code === 'FORBIDDEN') {
          this.logger.warn('inventory.projects_forbidden', { clusterId });
          return [];
        }
        throw error;
      }
    });
  }

  async getProjectRaw(_clusterId: string, projectId: string, environment?: string): Promise<RawRecord | null> {
    const { client } = this.endpointClient(environment);
    try {
      const response = await client.getJson<RawRecord>(`/v3/projects/${encodeURIComponent(projectId)}`);
      return asRecord(response.data);
    } catch (error) {
      if (error instanceof RancherError && ['FORBIDDEN', 'RESOURCE_NOT_FOUND'].includes(error.code)) return null;
      throw error;
    }
  }

  async buildProjects(
    clusterId: string,
    environment?: string,
    includeInaccessible = true,
  ): Promise<{ items: RawRecord[]; namespaces: RawRecord[]; namesById: Map<string, string> }> {
    const [visible, namespaces] = await Promise.all([
      this.listProjectsRaw(clusterId, environment),
      this.listNamespacesRaw(clusterId, environment),
    ]);
    const counts = new Map<string, number>();
    for (const namespace of namespaces) {
      const ref = projectRef(clusterId, namespace);
      if (ref) counts.set(ref.id, (counts.get(ref.id) ?? 0) + 1);
    }
    const items: RawRecord[] = [];
    const namesById = new Map<string, string>();
    for (const project of visible) {
      const id = asString(project.id) ?? '';
      const name = asString(project.name);
      if (name) namesById.set(id, name);
      items.push(projectProject(project, counts.get(id) ?? 0, true));
    }
    if (includeInaccessible) {
      for (const [id, count] of counts) {
        if (visible.some((project) => asString(project.id) === id)) continue;
        items.push(projectProject({ id }, count, false));
      }
    }
    return { items, namespaces, namesById };
  }

  async scopeNamespaces(
    clusterId: string,
    options: { namespace?: string; project?: string; allNamespaces?: boolean },
    environment?: string,
  ): Promise<{ namespaces: string[]; mode: 'namespace' | 'project' | 'all' }> {
    if (options.namespace && (options.project || options.allNamespaces)) {
      throw new RancherError('INVALID_ARGUMENT', 'namespace 不能与 project/allNamespaces 同时使用');
    }
    if (options.namespace) return { namespaces: [options.namespace], mode: 'namespace' };
    if (options.allNamespaces) {
      const raw = await this.listNamespacesRaw(clusterId, environment);
      return {
        namespaces: raw.map((item) => asString(asRecord(item.metadata).name) ?? '').filter(Boolean),
        mode: 'all',
      };
    }
    if (options.project) {
      const { project, namespaces } = await this.resolveProject(clusterId, options.project, environment);
      const projectId = asString(project.id) ?? '';
      return {
        namespaces: namespaces
          .filter((item) => projectRef(clusterId, item)?.id === projectId)
          .map((item) => asString(asRecord(item.metadata).name) ?? '')
          .filter(Boolean),
        mode: 'project',
      };
    }
    throw new RancherError('NAMESPACE_REQUIRED', '需要 namespace、project 或 allNamespaces=true', {
      hint: '已知命名空间时优先指定，避免全量扫描',
    });
  }

  async resolveProject(
    clusterId: string,
    identifier: string,
    environment?: string,
  ): Promise<{ project: RawRecord; namespaces: RawRecord[]; namesById: Map<string, string> }> {
    const { items, namespaces, namesById } = await this.buildProjects(clusterId, environment, true);
    const lower = identifier.toLowerCase();
    const exact = items.find((project) => asString(project.id) === identifier);
    const byShort = items.find((project) => {
      const id = asString(project.id) ?? '';
      return id.slice(id.indexOf(':') + 1) === identifier;
    });
    const byName = items.filter(
      (project) => project.accessible === true && (asString(project.name) ?? '').toLowerCase() === lower,
    );
    const candidate = exact ?? byShort ?? (byName.length === 1 ? byName[0] : undefined);
    if (!candidate) {
      if (byName.length > 1) {
        throw new RancherError('PROJECT_AMBIGUOUS', `项目名不唯一：${identifier}`, {
          hint: `请改用 id：${byName.map((project) => asString(project.id)).join(', ')}`,
        });
      }
      throw new RancherError('PROJECT_NOT_FOUND', `项目不存在：${identifier}`, {
        hint: '可用 rancher_list_projects 查看项目 id',
      });
    }
    return { project: candidate, namespaces, namesById };
  }

  async getCluster(environment: string | undefined, identifier: string): Promise<RawRecord> {
    const resolved = await this.resolveCluster(identifier, environment);
    const [namespaces, projects] = await Promise.all([
      this.listNamespacesRaw(resolved.clusterId, environment),
      this.listProjectsRaw(resolved.clusterId, environment),
    ]);
    const inferred = new Set<string>();
    for (const namespace of namespaces) {
      const ref = projectRef(resolved.clusterId, namespace);
      if (ref) inferred.add(ref.id);
    }
    let metricsAvailable = false;
    try {
      const { client } = this.endpointClient(environment);
      await client.getJson(`/k8s/clusters/${encodeURIComponent(resolved.clusterId)}/v1/metrics.k8s.io.nodes`, {
        query: { limit: 1 },
        timeoutMs: 3_000,
      });
      metricsAvailable = true;
    } catch {
      metricsAvailable = false;
    }
    return {
      ...projectCluster(resolved.cluster),
      conditions: projectConditions(resolved.cluster.conditions),
      counts: {
        projects: projects.length,
        namespaces: namespaces.length,
        visibleProjects: projects.length,
        inferredProjects: inferred.size,
      },
      metricsAvailable,
      links: {
        ui: `${this.environments.resolve(environment).baseUrl}/dashboard/c/${resolved.clusterId}`,
      },
    };
  }

  async getNamespace(
    environment: string | undefined,
    clusterId: string,
    namespace: string,
    options: { includeCounts?: boolean; includeQuotaUsage?: boolean } = {},
  ): Promise<RawRecord> {
    const { client } = this.endpointClient(environment);
    let response: { data: RawRecord };
    try {
      response = await client.getJson<RawRecord>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/namespaces/${encodeURIComponent(namespace)}`,
      );
    } catch (error) {
      if (error instanceof RancherError && error.code === 'RESOURCE_NOT_FOUND') {
        throw new RancherError('NAMESPACE_NOT_FOUND', `命名空间不存在：${namespace}`, {
          hint: '可用 rancher_list_namespaces 查看命名空间',
        });
      }
      throw error;
    }
    const raw = asRecord(response.data);
    const { namesById } = await this.buildProjects(clusterId, environment, true);
    const ref = projectRef(clusterId, raw);
    const namespaces = await this.listNamespacesRaw(clusterId, environment);
    const namespaceRaw = namespaces.find((item) => asString(asRecord(item.metadata).name) === namespace);
    const projected = projectNamespace(namespaceRaw ?? raw, clusterId, ref ? namesById.get(ref.id) : undefined);
    const result: RawRecord = { ...projected, labels: asRecord(asRecord(raw.metadata).labels) };

    if (options.includeCounts) {
      result.counts = await this.counts(client, clusterId, namespace);
    }
    if (options.includeQuotaUsage) {
      result.quotaUsage = await this.quotaUsage(client, clusterId, namespace);
    }
    return result;
  }

  private async counts(client: ReturnType<EnvironmentResolver['client']>, clusterId: string, namespace: string) {
    const resources: Array<[string, string]> = [
      ['pods', 'pods'],
      ['deployments', 'apps.deployments'],
      ['statefulsets', 'apps.statefulsets'],
    ];
    const entries = await Promise.all(
      resources.map(async ([key, resource]) => {
        try {
          const response = await client.getJson<Collection>(
            `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${resource}`,
            { query: { limit: 1, filter: `metadata.namespace=${namespace}` } },
          );
          return [key, response.data.pagination?.total ?? response.data.data?.length ?? 0] as const;
        } catch {
          return [key, null] as const;
        }
      }),
    );
    return Object.fromEntries(entries);
  }

  private async quotaUsage(client: ReturnType<EnvironmentResolver['client']>, clusterId: string, namespace: string) {
    try {
      const response = await client.getJson<Collection>(
        `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/resourcequotas`,
        { query: { limit: 10, filter: `metadata.namespace=${namespace}` } },
      );
      const quotas = asArray(response.data.data)
        .map(asRecord)
        .sort((left, right) =>
          (asString(asRecord(left.metadata).name) ?? '').localeCompare(asString(asRecord(right.metadata).name) ?? ''),
        );
      const quota = quotas[0] ?? {};
      if (Object.keys(quota).length === 0) return null;
      const used = asRecord(quota.status ? asRecord(quota.status).used : undefined);
      const hard = asRecord(quota.spec ? asRecord(quota.spec).hard : undefined);
      return quotaUsage(used, hard);
    } catch {
      return null;
    }
  }

  async listNodesRaw(clusterId: string, environment?: string): Promise<RawRecord[]> {
    const { endpoint, client } = this.endpointClient(environment);
    const key = `${endpoint.name}|${clusterId}|nodes`;
    return this.cached(key, async () => {
      const response = await client.getJson<Collection>(`/k8s/clusters/${encodeURIComponent(clusterId)}/v1/nodes`, {
        query: { limit: 1000 },
      });
      return asArray(response.data.data).map(asRecord);
    });
  }

  projectNodes(raw: RawRecord[]): RawRecord[] {
    return raw.map(projectNode);
  }

  projectNamespaces(raw: RawRecord[], clusterId: string, namesById: Map<string, string>): RawRecord[] {
    return raw.map((namespace) => {
      const ref = projectRef(clusterId, namespace);
      return projectNamespace(namespace, clusterId, ref ? namesById.get(ref.id) : undefined);
    });
  }

  invalidate(environment: string, clusterId?: string): void {
    const endpointName = this.environments.resolve(environment).name;
    const prefix = clusterId ? `${endpointName}|${clusterId}|` : `${endpointName}|`;
    this.cache.invalidatePrefix(prefix);
    this.logger.debug('inventory.cache_invalidated', { environment, clusterId });
  }
}
