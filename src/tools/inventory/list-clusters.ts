import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString, projectCluster } from '../../rancher/projections.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  nameContains: z.string().optional().describe('集群名包含'),
  state: z.enum(['active', 'updating', 'unavailable', 'any']).default('any'),
  ...pageShape,
});

export const listClustersTool: ToolDefinition = {
  name: 'rancher_list_clusters',
  title: '列出集群',
  description: '列出集群及状态、版本、节点数与容量。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = typeof args.environment === 'string' ? args.environment : undefined;
      const nameContains = typeof args.nameContains === 'string' ? args.nameContains.toLowerCase() : undefined;
      const state = typeof args.state === 'string' ? args.state : 'any';
      const all = (await ctx.inventory.listClusters(environment)).map(projectCluster);
      const filtered = all.filter((cluster) => {
        const name = (asString(cluster.name) ?? '').toLowerCase();
        return (!nameContains || name.includes(nameContains)) && (state === 'any' || cluster.state === state);
      });
      const page = paginate(filtered, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const lines = [
        `共 ${page.total} 个集群${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}`,
      ];
      for (const cluster of page.items) {
        const cpu = asRecord(cluster.cpu).percent;
        const memory = asRecord(cluster.memory).percent;
        lines.push(
          `- ${asString(cluster.name) ?? '?'} (${asString(cluster.id) ?? '?'}) ${cluster.state} · ${
            asString(cluster.kubernetesVersion) ?? '版本未知'
          } · ${asNumber(cluster.nodeCount) ?? '?'} 节点 · CPU ${cpu ?? '?'}% · 内存 ${memory ?? '?'}%`,
        );
      }
      return textResult(lines.join('\n'), { ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
