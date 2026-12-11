import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().optional().describe('命名空间；省略时查全部'),
  action: z.enum(['install', 'upgrade', 'uninstall', 'any']).default('any'),
  onlyFailed: z.boolean().default(false),
  sinceMinutes: z.number().int().min(1).max(10080).default(1440),
  limit: z.number().int().min(1).max(200).default(100),
});

export const listOperationsTool: ToolDefinition = {
  name: 'rancher_list_operations',
  title: '列出 Helm 操作',
  description: '列出 Helm 安装/升级/卸载操作及失败信息。',
  toolset: 'diagnose',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const operations = await ctx.operations.list(
        resolved.clusterId,
        {
          namespace: stringArg(args, 'namespace'),
          action: typeof args.action === 'string' ? args.action : 'any',
          onlyFailed: args.onlyFailed === true,
          sinceMinutes: typeof args.sinceMinutes === 'number' ? args.sinceMinutes : 1440,
          limit: typeof args.limit === 'number' ? args.limit : 100,
        },
        environment,
      );
      const failed = operations.filter((operation) => operation.error === true || operation.stalled === true).length;
      const lines = [`共 ${operations.length} 条操作记录${failed > 0 ? `，失败/停滞 ${failed} 条` : ''}`];
      for (const operation of operations.slice(0, 20)) {
        lines.push(
          `- ${String(operation.releaseName ?? operation.name)} ${String(operation.action ?? '?')} · ${operation.error === true || operation.stalled === true ? `失败：${String(operation.message ?? '')}` : '完成'} · ${String(operation.createdAt ?? '')}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, operations });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
