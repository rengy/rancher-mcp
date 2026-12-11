import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { operationLogPreview } from '../../services/operations.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().min(1).describe('操作记录所在命名空间'),
  name: z.string().min(1).describe('操作记录名'),
  includeLogs: z.boolean().default(true).describe('读取 Helm 输出'),
});

export const getOperationTool: ToolDefinition = {
  name: 'rancher_get_operation',
  title: '查看 Helm 操作',
  description: '查看单条操作详情与 Helm 输出。',
  toolset: 'diagnose',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const operation = await ctx.operations.get(
        resolved.clusterId,
        stringArg(args, 'namespace') ?? '',
        stringArg(args, 'name') ?? '',
        args.includeLogs !== false,
        environment,
      );
      const failed = operation.error === true || operation.stalled === true;
      const lines = [
        `${String(operation.releaseName ?? operation.name)} ${String(operation.action ?? '?')} ${failed ? '失败' : '完成'}${operation.message ? `（${String(operation.message)}）` : ''}`,
      ];
      const conditions = Array.isArray(operation.conditions) ? operation.conditions : [];
      for (const condition of conditions) {
        lines.push(
          `- ${String((condition as Record<string, unknown>).type ?? '?')}=${String((condition as Record<string, unknown>).status ?? '?')}${(condition as Record<string, unknown>).message ? `：${String((condition as Record<string, unknown>).message)}` : ''}`,
        );
      }
      const preview = operationLogPreview(typeof operation.logs === 'string' ? operation.logs : null);
      if (preview) lines.push(preview);
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...operation });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
