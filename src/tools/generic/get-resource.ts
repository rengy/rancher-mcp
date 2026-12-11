import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asRecord, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  resource: z.string().min(1).describe('见 list_resources；Secret 永远拒绝'),
  namespace: z.string().optional(),
  name: z.string().min(1),
  clusterScoped: z.boolean().default(false),
  includeData: z.boolean().default(false).describe('ConfigMap 是否返回 data'),
});

export const getResourceTool: ToolDefinition = {
  name: 'rancher_get_resource',
  title: '查看通用资源',
  description: '查看单个资源详情（Secret 除外）。',
  toolset: 'generic',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const resource = await ctx.generic.get(
        resolved.clusterId,
        stringArg(args, 'resource') ?? '',
        stringArg(args, 'namespace'),
        stringArg(args, 'name') ?? '',
        { clusterScoped: args.clusterScoped === true, includeData: args.includeData === true },
        environment,
      );
      const meta = asRecord(resource.metadata);
      const lines = [
        `${String(resource.kind ?? '')} ${asString(meta.namespace) ? `${String(meta.namespace)}/` : ''}${asString(meta.name) ?? ''}`,
      ];
      if (Array.isArray(resource.keys)) lines.push(`ConfigMap keys：${resource.keys.join(', ')}`);
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, resource });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
