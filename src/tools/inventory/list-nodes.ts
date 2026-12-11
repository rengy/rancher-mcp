import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asString } from '../../rancher/projections.js';
import { boolArg, stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  nameContains: z.string().optional().describe('节点名包含'),
  onlyPressure: z.boolean().default(false).describe('只返回未 Ready 或有压力的节点'),
  ...pageShape,
});

export const listNodesTool: ToolDefinition = {
  name: 'rancher_list_nodes',
  title: '列出节点',
  description: '列出节点健康、架构与容量。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const raw = await ctx.inventory.listNodesRaw(resolved.clusterId, environment);
      const nameContains = (stringArg(args, 'nameContains') ?? '').toLowerCase();
      const onlyPressure = boolArg(args, 'onlyPressure') ?? false;
      const filtered = ctx.inventory.projectNodes(raw).filter((node) => {
        const pressures = Array.isArray(node.pressures) ? node.pressures : [];
        return (
          (!nameContains || (asString(node.name) ?? '').toLowerCase().includes(nameContains)) &&
          (!onlyPressure || node.ready !== true || pressures.length > 0 || node.unschedulable === true)
        );
      });
      const page = paginate(filtered, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const lines = [
        `集群 ${resolved.clusterId} 共 ${page.total} 个节点${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}`,
      ];
      for (const node of page.items) {
        const pressures = Array.isArray(node.pressures) ? node.pressures : [];
        lines.push(
          `- ${asString(node.name) ?? '?'} ${node.ready === true ? 'Ready' : 'NotReady'} · ${(Array.isArray(node.roles) ? node.roles : []).join(',')} · ${asString(node.architecture) ?? '?'} · ${
            pressures.length > 0 ? `压力：${pressures.join(',')}` : '无压力'
          }`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
