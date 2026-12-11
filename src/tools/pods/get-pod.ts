import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { errorResult, textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().optional().describe('命名空间；name 支持 ns/name 简写时省略'),
  name: z.string().min(1).describe('Pod 名，或 ns/name'),
  includeEvents: z.boolean().default(false).describe('附带最近 30 分钟事件'),
  includeMetrics: z.boolean().default(false).describe('附带容器 CPU/内存用量'),
});

export const getPodTool: ToolDefinition = {
  name: 'rancher_get_pod',
  title: '查看 Pod',
  description: '查看 Pod 状态、容器状态与最近终止原因。',
  toolset: 'pods',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const rawName = stringArg(args, 'name') ?? '';
      const slash = rawName.indexOf('/');
      const namespace = stringArg(args, 'namespace') ?? (slash > 0 ? rawName.slice(0, slash) : '');
      const name = slash > 0 ? rawName.slice(slash + 1) : rawName;
      if (!namespace || !name) {
        return errorResult('NAMESPACE_REQUIRED', '需要 namespace，或 name 使用 ns/name 形式');
      }
      const pod = await ctx.workloads.getPod(resolved.clusterId, namespace, name, environment, {
        includeEvents: args.includeEvents === true,
        includeMetrics: args.includeMetrics === true,
      });
      const scheduling = asRecord(pod.scheduling);
      const lines = [
        `Pod ${namespace}/${name}：${asString(pod.phase) ?? '?'}，ready ${asString(pod.ready) ?? '?'}，restarts ${asNumber(pod.restarts) ?? 0}`,
      ];
      if (scheduling.scheduled === false) {
        lines.push(
          `未调度：${asString(scheduling.reason) ?? 'Unknown'} — ${asString(scheduling.message) ?? '无调度消息'}`,
        );
      }
      const containers = Array.isArray(pod.containers) ? pod.containers : [];
      for (const container of containers.slice(0, 5)) {
        const rec = asRecord(container);
        if (rec.ready !== true || rec.reason) {
          lines.push(
            `容器 ${asString(rec.name) ?? '?'}：${asString(rec.state) ?? '?'} ${asString(rec.reason) ?? ''}`.trim(),
          );
        }
      }
      const initContainers = Array.isArray(pod.initContainers) ? pod.initContainers : [];
      for (const container of initContainers) {
        const rec = asRecord(container);
        if (rec.ready !== true) {
          lines.push(
            `init ${asString(rec.name) ?? '?'}：${asString(rec.state) ?? '?'} ${asString(rec.reason) ?? ''}`.trim(),
          );
        }
      }
      const events = Array.isArray(pod.events) ? pod.events : [];
      for (const event of events.slice(0, 3)) {
        const rec = asRecord(event);
        lines.push(`事件 ${asString(rec.reason) ?? '?'} ×${asNumber(rec.count) ?? 1}：${asString(rec.message) ?? ''}`);
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...pod });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
