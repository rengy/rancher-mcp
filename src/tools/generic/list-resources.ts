import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  resource: z
    .string()
    .min(1)
    .describe('services / ingresses / endpoints / hpa / pvc / pv / storageclass / configmaps / pdb / networkpolicy'),
  namespace: z.string().optional(),
  clusterScoped: z.boolean().default(false).describe('PV/StorageClass 等集群级资源必须为 true'),
  nameContains: z.string().optional(),
  ...pageShape,
});

export const listResourcesTool: ToolDefinition = {
  name: 'rancher_list_resources',
  title: '列出通用资源',
  description: '列出 Service、Ingress、Endpoints、HPA、PV、ConfigMap 等资源。',
  toolset: 'generic',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      let items = await ctx.generic.list(
        resolved.clusterId,
        stringArg(args, 'resource') ?? '',
        {
          namespace: stringArg(args, 'namespace'),
          clusterScoped: args.clusterScoped === true,
          limit: 200,
        },
        environment,
      );
      const nameContains = (stringArg(args, 'nameContains') ?? '').toLowerCase();
      if (nameContains)
        items = items.filter((item) => (asString(item.name) ?? '').toLowerCase().includes(nameContains));
      const page = paginate(items, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const lines = [
        `共 ${page.total} 个资源${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}`,
      ];
      for (const item of page.items) {
        lines.push(
          `- ${asString(item.namespace) ? `${String(item.namespace)}/` : ''}${String(item.name)} · ${String(item.kind ?? '')}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
