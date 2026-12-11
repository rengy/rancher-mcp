import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
});

export const getClusterTool: ToolDefinition = {
  name: 'rancher_get_cluster',
  title: '查看集群',
  description: '查看集群详情、条件与项目/命名空间计数。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const cluster = await ctx.inventory.getCluster(stringArg(args, 'environment'), stringArg(args, 'cluster') ?? '');
      const counts = asRecord(cluster.counts);
      const cpu = asRecord(cluster.cpu).percent;
      const memory = asRecord(cluster.memory).percent;
      const lines = [
        `集群 ${asString(cluster.name) ?? '?'} (${asString(cluster.id) ?? '?'})：${cluster.state}，${
          asNumber(cluster.nodeCount) ?? '?'
        } 节点`,
        `版本：${asString(cluster.kubernetesVersion) ?? '未知'} · CPU ${cpu ?? '?'}% · 内存 ${memory ?? '?'}%`,
        `项目：${counts.inferredProjects ?? '?'} 个（可见 ${counts.projects ?? '?'}）；命名空间：${counts.namespaces ?? '?'}`,
        `Metrics：${cluster.metricsAvailable === true ? '可用' : '不可用'}`,
      ];
      return textResult(lines.join('\n'), { ...cluster });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
