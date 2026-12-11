import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asArray, asNumber, asRecord, asString } from '../../rancher/projections.js';
import { WORKLOAD_KINDS, type WorkloadKind } from '../../rancher/runtime.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().min(1).describe('命名空间'),
  name: z.string().min(1).describe('工作负载名'),
  kind: z.enum(WORKLOAD_KINDS).default('deployment'),
});

export const diagnoseWorkloadTool: ToolDefinition = {
  name: 'rancher_diagnose_workload',
  title: '诊断工作负载',
  description: '诊断工作负载异常：状态、Pod、事件、日志与资源。',
  toolset: 'diagnose',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const namespace = stringArg(args, 'namespace') ?? '';
      const name = stringArg(args, 'name') ?? '';
      const kind = (typeof args.kind === 'string' ? args.kind : 'deployment') as WorkloadKind;
      const workload = await ctx.workloads.getWorkload(
        resolved.clusterId,
        namespace,
        kind,
        name,
        environment,
        true,
        true,
      );
      const pods = asArray(workload.pods).map(asRecord);
      const unhealthy = pods.filter((pod) => {
        const [readyCount, total] = String(pod.ready ?? '0/0')
          .split('/')
          .map(Number);
        return pod.phase !== 'Running' || (readyCount ?? 0) < (total ?? 0);
      });
      const firstPod = asString(unhealthy[0]?.name) ?? asString(pods[0]?.name);
      let logs: string | null = null;
      if (firstPod) {
        try {
          const result = await ctx.workloads.getPodLogs(
            resolved.clusterId,
            namespace,
            firstPod,
            { tailLines: 100, grep: 'ERROR|Exception|error|FATAL' },
            environment,
          );
          logs = typeof result.text === 'string' ? result.text : null;
        } catch {
          logs = null;
        }
      }
      const facts: string[] = [];
      const causes: string[] = [];
      const suggestions: string[] = [];
      const desired = asNumber(workload.desired) ?? 0;
      const ready = asNumber(workload.ready) ?? 0;
      facts.push(`${kind} ${namespace}/${name}：ready ${ready}/${desired}`);
      if (desired > 0 && ready === 0) facts.push('当前没有可用副本');
      const events = asArray(workload.events).map(asRecord);
      const warnings = events.filter((event) => event.type === 'Warning');
      if (warnings.length > 0) facts.push(`最近 Warning 事件 ${warnings.length} 条`);
      const eventMessages = warnings.map((event) => String(event.message ?? ''));
      if (eventMessages.some((message) => message.includes('persistentvolumeclaim'))) {
        causes.push('Pod 引用不存在的 PVC');
        suggestions.push('检查 PVC 名称与 StorageClass；补建 PVC 后重新部署');
      }
      for (const pod of unhealthy.slice(0, 3)) {
        facts.push(`Pod ${String(pod.name)}：${String(pod.phase ?? '?')} ${String(pod.ready ?? '?')}`);
      }
      for (const event of warnings.slice(0, 5)) {
        if (String(event.message ?? '').includes('ImagePullBackOff')) {
          causes.push('镜像拉取失败');
          suggestions.push('检查镜像名/tag 与 imagePullSecret');
        }
      }
      if (causes.length === 0) causes.push('未从当前证据中确认单一根因');
      if (suggestions.length === 0) suggestions.push('查看 get_pod 的调度/容器等待原因，或 get_pod_logs 进一步定位');
      const lines = [
        `诊断 ${kind} ${namespace}/${name}：${ready}/${desired} ready${warnings.length > 0 ? `，${warnings.length} 条 Warning` : ''}`,
        `事实：${facts.join('；')}`,
        `可能原因：${causes.join('；')}`,
        `建议：${suggestions.join('；')}`,
      ];
      if (logs) lines.push(`日志摘录：\n${logs.split('\n').slice(0, 10).join('\n')}`);
      return textResult(lines.join('\n'), {
        cluster: resolved.clusterId,
        workload,
        pods: unhealthy.slice(0, 3),
        warnings: warnings.slice(0, 5),
        logs,
        facts,
        possibleCauses: causes,
        suggestions,
      });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
