import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  kind: z.enum(['deployment', 'statefulset']).default('deployment'),
  namespace: z.string().min(1).describe('命名空间'),
  name: z.string().min(1).describe('工作负载名'),
  replicas: z.number().int().min(0).max(500).describe('目标副本数'),
  confirmToken: z.string().optional().describe('第一次调用返回，确认后回传'),
});

export const scaleWorkloadTool: ToolDefinition = {
  name: 'rancher_scale_workload',
  title: '扩缩容工作负载',
  description: '调整工作负载副本数（需确认）。',
  toolset: 'workloads',
  minMode: 'standard',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const replicas = typeof args.replicas === 'number' ? args.replicas : 0;
      const result = await ctx.write.scale(
        stringArg(args, 'cluster') ?? '',
        (typeof args.kind === 'string' ? args.kind : 'deployment') as 'deployment' | 'statefulset',
        stringArg(args, 'namespace') ?? '',
        stringArg(args, 'name') ?? '',
        replicas,
        stringArg(args, 'environment'),
        stringArg(args, 'confirmToken'),
      );
      if (result.status === 'confirmation_required') {
        return textResult(String(result.preview), { ...result });
      }
      return textResult(`已提交扩缩容到 ${replicas} 副本`, { ...result });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
