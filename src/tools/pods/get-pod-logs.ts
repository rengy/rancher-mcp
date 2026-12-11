import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  namespace: z.string().min(1).describe('命名空间'),
  pod: z.string().min(1).describe('Pod 名'),
  container: z.string().optional().describe('容器名；省略时取第一个容器'),
  tailLines: z.number().int().min(1).max(5000).default(500),
  sinceSeconds: z.number().int().min(1).max(604800).optional(),
  previous: z.boolean().default(false).describe('读取上一实例日志'),
  timestamps: z.boolean().default(false),
  grep: z.string().optional().describe('正则过滤'),
  contextLines: z.number().int().min(0).max(5).default(0),
  maxBytes: z.number().int().min(1024).max(1048576).default(262144),
});

export const getPodLogsTool: ToolDefinition = {
  name: 'rancher_get_pod_logs',
  title: '读取 Pod 日志',
  description: '读取 Pod 日志（尾部、时间段、上一次、关键字）。',
  toolset: 'pods',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const result = await ctx.workloads.getPodLogs(
        resolved.clusterId,
        stringArg(args, 'namespace') ?? '',
        stringArg(args, 'pod') ?? '',
        {
          container: stringArg(args, 'container'),
          tailLines: typeof args.tailLines === 'number' ? args.tailLines : 500,
          sinceSeconds: typeof args.sinceSeconds === 'number' ? args.sinceSeconds : undefined,
          previous: args.previous === true,
          timestamps: args.timestamps === true,
          grep: stringArg(args, 'grep'),
          contextLines: typeof args.contextLines === 'number' ? args.contextLines : 0,
          maxBytes: typeof args.maxBytes === 'number' ? args.maxBytes : 262144,
        },
        environment,
      );
      const header = `Pod ${stringArg(args, 'namespace')}/${stringArg(args, 'pod')} 容器 ${String(result.container)}：${String(result.lines)} 行${result.truncated ? '（已截断）' : ''}`;
      return textResult(`${header}\n${String(result.text)}`, { cluster: resolved.clusterId, ...result });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
