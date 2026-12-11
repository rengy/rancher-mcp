import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().optional().describe('命名空间'),
  project: z.string().optional().describe('项目 id 或显示名；与 namespace 互斥'),
  allNamespaces: z.boolean().default(false).describe('扫描全部命名空间（可能较慢）'),
  workload: z.string().optional().describe('按所属控制器名过滤'),
  node: z.string().optional().describe('节点名'),
  phase: z.enum(['Pending', 'Running', 'Succeeded', 'Failed', 'Unknown']).optional(),
  onlyUnhealthy: z.boolean().default(false).describe('只返回异常 Pod'),
  nameContains: z.string().optional().describe('名称包含'),
  labelSelector: z.string().optional().describe('标签选择器'),
  ...pageShape,
});

export const listPodsTool: ToolDefinition = {
  name: 'rancher_list_pods',
  title: '列出 Pod',
  description: '列出 Pod，突出未就绪、重启与异常状态。',
  toolset: 'pods',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const pods = await ctx.workloads.listPods(
        resolved.clusterId,
        {
          namespace: stringArg(args, 'namespace'),
          project: stringArg(args, 'project'),
          allNamespaces: args.allNamespaces === true,
        },
        {
          workload: stringArg(args, 'workload'),
          node: stringArg(args, 'node'),
          phase: stringArg(args, 'phase'),
          onlyUnhealthy: args.onlyUnhealthy === true,
          nameContains: stringArg(args, 'nameContains'),
          labelSelector: stringArg(args, 'labelSelector'),
        },
        environment,
      );
      const page = paginate(pods, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const unhealthy = page.items.filter((pod) => pod.phase !== 'Running' || pod.restarts !== 0).length;
      const lines = [
        `共 ${page.total} 个 Pod${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}${
          unhealthy > 0 ? `；异常 ${unhealthy} 个` : ''
        }`,
      ];
      for (const pod of page.items) {
        lines.push(
          `- ${asString(pod.namespace) ?? '?'}/${asString(pod.name) ?? '?'} ${asString(pod.phase) ?? '?'} ready ${asString(pod.ready) ?? '?'} restarts ${asNumber(pod.restarts) ?? 0} · ${asString(asRecord(pod.owner).kind) ?? '无 owner'}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
