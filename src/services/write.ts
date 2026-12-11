import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EnvironmentResolver } from '../app.js';
import { RancherError } from '../rancher/errors.js';
import { asArray, asNumber, asRecord, asString, type RawRecord } from '../rancher/projections.js';

const TTL_MS = 300_000;
const COLLECTIONS: Record<string, string> = {
  deployment: 'apps.deployments',
  statefulset: 'apps.statefulsets',
  daemonset: 'apps.daemonsets',
};

interface WritePreview {
  environment: string;
  cluster: string;
  kind: string;
  namespace: string;
  name: string;
  params: Record<string, unknown>;
  preview: string;
  confirmToken: string;
  expiresAt: string;
}

export class WriteService {
  private readonly secret = process.env.RANCHER_MCP_CONFIRM_SECRET ?? randomBytes(32).toString('hex');

  constructor(private readonly environments: EnvironmentResolver) {}

  private tokenFor(
    environment: string,
    clusterId: string,
    kind: string,
    namespace: string,
    name: string,
    params: Record<string, unknown>,
  ): { token: string; exp: number } {
    const exp = Date.now() + TTL_MS;
    const payload = JSON.stringify({ environment, clusterId, kind, namespace, name, params, exp });
    const sig = createHmac('sha256', this.secret).update(payload).digest('base64url');
    return { token: Buffer.from(JSON.stringify({ payload, sig })).toString('base64url'), exp };
  }

  private verify(
    token: string,
    expected: {
      environment: string;
      clusterId: string;
      kind: string;
      namespace: string;
      name: string;
      params: Record<string, unknown>;
    },
  ): void {
    let parsed: { payload?: string; sig?: string };
    try {
      parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as { payload?: string; sig?: string };
    } catch {
      throw new RancherError('CONFIRMATION_INVALID', '确认令牌格式不合法');
    }
    if (!parsed.payload || !parsed.sig) throw new RancherError('CONFIRMATION_INVALID', '确认令牌缺少字段');
    const sig = createHmac('sha256', this.secret).update(parsed.payload).digest('base64url');
    const left = Buffer.from(sig);
    const right = Buffer.from(parsed.sig);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new RancherError('CONFIRMATION_INVALID', '确认令牌签名不匹配');
    }
    const data = JSON.parse(parsed.payload) as {
      environment: string;
      clusterId: string;
      kind: string;
      namespace: string;
      name: string;
      params: Record<string, unknown>;
      exp: number;
    };
    if (Date.now() > data.exp) throw new RancherError('CONFIRMATION_INVALID', '确认令牌已过期，请重新发起');
    for (const key of ['environment', 'clusterId', 'kind', 'namespace', 'name'] as const) {
      if (data[key] !== expected[key]) {
        throw new RancherError('CONFIRMATION_INVALID', '确认令牌与当前目标不匹配');
      }
    }
    if (JSON.stringify(data.params) !== JSON.stringify(expected.params)) {
      throw new RancherError('CONFIRMATION_INVALID', '确认令牌与当前参数不匹配');
    }
  }

  private resolve(environment: string | undefined, cluster: string) {
    const endpoint = this.environments.resolve(environment);
    const client = this.environments.client(endpoint);
    return { endpoint, client };
  }

  private async getWorkload(clusterId: string, kind: string, namespace: string, name: string, environment?: string) {
    const collection = COLLECTIONS[kind];
    if (!collection) throw new RancherError('UNSUPPORTED', `不支持的工作负载类型：${kind}`);
    const response = await this.resolve(environment, clusterId).client.getJson<RawRecord>(
      `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/${collection}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
    );
    return asRecord(response.data);
  }

  async restart(
    cluster: string,
    kind: 'deployment' | 'statefulset' | 'daemonset',
    namespace: string,
    name: string,
    environment?: string,
    confirmToken?: string,
  ): Promise<RawRecord> {
    const resolved = await this.inventoryCluster(cluster, environment);
    const raw = await this.getWorkload(resolved.clusterId, kind, namespace, name, environment);
    const status = asRecord(raw.status);
    const spec = asRecord(raw.spec);
    const params = { kind };
    const preview = `即将滚动重启 ${kind} ${namespace}/${name}；当前 ${asNumber(status.readyReplicas) ?? 0}/${asNumber(spec.replicas) ?? 0} Ready。令牌 5 分钟内有效。`;
    if (!confirmToken) {
      const { token, exp } = this.tokenFor(resolved.endpoint, resolved.clusterId, kind, namespace, name, params);
      return { status: 'confirmation_required', preview, confirmToken: token, expiresAt: new Date(exp).toISOString() };
    }
    this.verify(confirmToken, {
      environment: resolved.endpoint,
      clusterId: resolved.clusterId,
      kind,
      namespace,
      name,
      params,
    });
    await this.resolve(environment, cluster).client.patchJson(
      nativeWorkloadPath(resolved.clusterId, kind, namespace, name),
      {
        spec: {
          template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } },
        },
      },
    );
    return { status: 'executed', action: 'restart', kind, namespace, name };
  }

  async scale(
    cluster: string,
    kind: 'deployment' | 'statefulset',
    namespace: string,
    name: string,
    replicas: number,
    environment?: string,
    confirmToken?: string,
  ): Promise<RawRecord> {
    const resolved = await this.inventoryCluster(cluster, environment);
    const raw = await this.getWorkload(resolved.clusterId, kind, namespace, name, environment);
    const current = asNumber(asRecord(raw.spec).replicas) ?? 0;
    const params = { kind, replicas };
    const preview = `即将把 ${kind} ${namespace}/${name} 从 ${current} 扩缩到 ${replicas} 副本。令牌 5 分钟内有效。`;
    if (!confirmToken) {
      const { token, exp } = this.tokenFor(resolved.endpoint, resolved.clusterId, kind, namespace, name, params);
      return { status: 'confirmation_required', preview, confirmToken: token, expiresAt: new Date(exp).toISOString() };
    }
    this.verify(confirmToken, {
      environment: resolved.endpoint,
      clusterId: resolved.clusterId,
      kind,
      namespace,
      name,
      params,
    });
    await this.resolve(environment, cluster).client.patchJson(
      nativeWorkloadPath(resolved.clusterId, kind, namespace, name),
      { spec: { replicas } },
    );
    return { status: 'executed', action: 'scale', kind, namespace, name, replicas };
  }

  private async inventoryCluster(cluster: string, environment?: string) {
    const endpoint = this.environments.resolve(environment);
    const response = await this.environments.client(endpoint).getJson<{ data?: unknown[] }>('/v3/clusters', {
      query: { limit: 500 },
    });
    const clusters = asArray(response.data.data).map(asRecord);
    const found =
      clusters.find((item) => asString(item.id) === cluster) ??
      clusters.find((item) => (asString(item.name) ?? '').toLowerCase() === cluster.toLowerCase());
    if (!found) throw new RancherError('CLUSTER_NOT_FOUND', `集群不存在：${cluster}`);
    return { endpoint: endpoint.name, clusterId: asString(found.id) ?? '' };
  }
}

function nativeWorkloadPath(clusterId: string, kind: string, namespace: string, name: string): string {
  const resource = kind === 'deployment' ? 'deployments' : kind === 'statefulset' ? 'statefulsets' : 'daemonsets';
  return `/k8s/clusters/${encodeURIComponent(clusterId)}/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/${resource}/${encodeURIComponent(name)}`;
}
