import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { probeEndpoint } from '../../rancher/probe.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
});

export const probeEnvironmentTool: ToolDefinition = {
  name: 'rancher_probe_environment',
  title: '检查端点',
  description: '检查端点连通性、身份与可用能力。',
  toolset: 'discovery',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = typeof args.environment === 'string' ? args.environment : undefined;
      const endpoint = ctx.environments.resolve(environment);
      const report = await probeEndpoint(ctx.environments.client(endpoint), {
        ...(ctx.config.defaultCluster ? { cluster: ctx.config.defaultCluster } : {}),
      });

      const first =
        report.status === 'ok'
          ? `端点 ${report.endpoint} 可用：Rancher ${report.serverVersion ?? '未知版本'}，集群 ${report.clusters.active}/${report.clusters.total} active`
          : report.status === 'unauthenticated'
            ? `端点 ${report.endpoint} 可达但认证失败`
            : `端点 ${report.endpoint} 不可达`;
      const lines = [first];
      if (report.user) lines.push(`身份：${report.user.username || report.user.id}`);
      lines.push(`API 版本：${report.apiPrefix}`);
      if (report.clusters.scanned < report.clusters.total) {
        lines.push(`集群统计：已扫描 ${report.clusters.scanned} 个，total=${report.clusters.total}`);
      }
      lines.push(`延迟：${report.latencyMs} ms`);
      if (report.problems.length > 0) {
        lines.push(`问题：${report.problems.length} 个`);
        for (const problem of report.problems.slice(0, 3)) {
          lines.push(`- ${problem.code}: ${problem.message}`);
        }
      }
      return textResult(lines.join('\n'), { ...report });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
