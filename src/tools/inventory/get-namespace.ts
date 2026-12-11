import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asRecord, asString } from '../../rancher/projections.js';
import { boolArg, stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().min(1).describe('命名空间名'),
  includeCounts: z.boolean().default(false).describe('统计 Pod/Deployment/StatefulSet'),
  includeQuotaUsage: z.boolean().default(false).describe('读取 ResourceQuota 的 hard/used'),
});

export const getNamespaceTool: ToolDefinition = {
  name: 'rancher_get_namespace',
  title: '查看命名空间',
  description: '查看命名空间详情、配额与资源计数。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const namespace = await ctx.inventory.getNamespace(
        environment,
        resolved.clusterId,
        stringArg(args, 'namespace') ?? '',
        {
          includeCounts: boolArg(args, 'includeCounts') ?? false,
          includeQuotaUsage: boolArg(args, 'includeQuotaUsage') ?? false,
        },
      );
      const lines = [
        `命名空间 ${asString(namespace.name) ?? '?'}：${namespace.state}，项目 ${asString(namespace.projectName) ?? '(不可见)'} (${asString(namespace.projectId) ?? '无'})`,
      ];
      const quota = asRecord(namespace.quota);
      if (Object.keys(quota).length > 0) {
        lines.push(
          `配额：${Object.entries(quota)
            .map(([key, value]) => `${key}=${String(value)}`)
            .join(', ')}`,
        );
      }
      const counts = asRecord(namespace.counts);
      if (Object.keys(counts).length > 0) {
        lines.push(
          `资源：Pod ${counts.pods ?? '?'} · Deployment ${counts.deployments ?? '?'} · StatefulSet ${counts.statefulsets ?? '?'}`,
        );
      }
      const usage = asRecord(namespace.quotaUsage);
      if (Object.keys(usage).length > 0) {
        lines.push(
          `配额使用：${Object.entries(usage)
            .slice(0, 4)
            .map(([key, value]) => `${key} ${asRecord(value).percent ?? '?'}%`)
            .join(' · ')}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...namespace });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
