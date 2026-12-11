import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString } from '../../rancher/projections.js';
import { WORKLOAD_KINDS, type WorkloadKind } from '../../rancher/runtime.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  kind: z.enum(WORKLOAD_KINDS).default('deployment'),
  namespace: z.string().min(1).describe('命名空间'),
  name: z.string().min(1).describe('工作负载名'),
  includePods: z.boolean().default(false).describe('附带 Pod 摘要'),
  includeEvents: z.boolean().default(false).describe('附带最近 Warning 事件'),
});

export const getWorkloadTool: ToolDefinition = {
  name: 'rancher_get_workload',
  title: '查看工作负载',
  description: '查看工作负载状态、容器、调度约束与最近变更。',
  toolset: 'workloads',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const kind = (typeof args.kind === 'string' ? args.kind : 'deployment') as WorkloadKind;
      const workload = await ctx.workloads.getWorkload(
        resolved.clusterId,
        stringArg(args, 'namespace') ?? '',
        kind,
        stringArg(args, 'name') ?? '',
        environment,
        args.includePods === true,
        args.includeEvents === true,
      );
      const replicas = `ready ${asNumber(workload.ready) ?? 0}/${asNumber(workload.desired) ?? 0}`;
      const generationHint =
        workload.generation !== null &&
        workload.observedGeneration !== null &&
        workload.generation !== workload.observedGeneration
          ? '；控制器尚未处理最新变更'
          : '';
      const lines = [
        `${kind} ${asString(workload.namespace) ?? '?'}/${asString(workload.name) ?? '?'}：${replicas}${generationHint}`,
      ];
      const conditions = Array.isArray(workload.conditions) ? workload.conditions : [];
      for (const condition of conditions.slice(0, 4)) {
        const rec = asRecord(condition);
        lines.push(
          `- ${asString(rec.type) ?? '?'}=${asString(rec.status) ?? '?'}${rec.reason ? ` (${String(rec.reason)})` : ''}`,
        );
      }
      const containers = Array.isArray(workload.containers) ? workload.containers : [];
      for (const container of containers.slice(0, 5)) {
        const rec = asRecord(container);
        lines.push(`容器 ${asString(rec.name) ?? '?'}：${asString(rec.image) ?? '?'}`);
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...workload });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
