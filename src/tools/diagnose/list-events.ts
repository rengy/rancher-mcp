import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().optional(),
  project: z.string().optional(),
  allNamespaces: z.boolean().default(false),
  type: z.enum(['Warning', 'Normal', 'any']).default('any'),
  sinceMinutes: z.number().int().min(1).max(1440).default(60),
  involvedName: z.string().optional().describe('只看某个对象的事件'),
  limit: z.number().int().min(1).max(200).default(100),
});

export const listEventsTool: ToolDefinition = {
  name: 'rancher_list_events',
  title: '查看事件',
  description: '查看事件，Warning 优先。',
  toolset: 'diagnose',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const events = await ctx.workloads.listEvents(
        resolved.clusterId,
        {
          namespace: stringArg(args, 'namespace'),
          project: stringArg(args, 'project'),
          allNamespaces: args.allNamespaces === true,
        },
        {
          type: typeof args.type === 'string' && args.type !== 'any' ? args.type : undefined,
          sinceMinutes: typeof args.sinceMinutes === 'number' ? args.sinceMinutes : 60,
          involvedName: stringArg(args, 'involvedName'),
          limit: typeof args.limit === 'number' ? args.limit : 100,
        },
        environment,
      );
      const warnings = events.filter((event) => event.type === 'Warning').length;
      const lines = [
        `最近 ${typeof args.sinceMinutes === 'number' ? args.sinceMinutes : 60} 分钟 ${events.length} 条事件，其中 Warning ${warnings} 条`,
      ];
      for (const event of events.slice(0, 20)) {
        lines.push(
          `- ${event.type ?? '?'} ${event.reason ?? '?'} ×${event.count ?? 1} · ${String((event.object as Record<string, unknown>)?.kind ?? '')}/${String((event.object as Record<string, unknown>)?.name ?? '')}：${event.message ?? ''}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, events });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
