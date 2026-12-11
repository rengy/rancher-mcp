import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asString } from '../../rancher/projections.js';
import { boolArg, stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  nameContains: z.string().optional().describe('项目显示名包含'),
  includeInaccessible: z.boolean().default(true).describe('合并不可见但被命名空间引用的项目'),
  ...pageShape,
});

export const listProjectsTool: ToolDefinition = {
  name: 'rancher_list_projects',
  title: '列出项目',
  description: '列出项目及命名空间数量、配额。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const includeInaccessible = boolArg(args, 'includeInaccessible') ?? true;
      const { items } = await ctx.inventory.buildProjects(resolved.clusterId, environment, includeInaccessible);
      const nameContains = (stringArg(args, 'nameContains') ?? '').toLowerCase();
      const filtered = items.filter(
        (project) => !nameContains || (asString(project.name) ?? '').toLowerCase().includes(nameContains),
      );
      const page = paginate(filtered, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const lines = [
        `集群 ${resolved.clusterId} 共 ${page.total} 个项目${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}`,
      ];
      for (const project of page.items) {
        lines.push(
          `- ${asString(project.name) ?? '(不可见)'} (${asString(project.id) ?? '?'}) ${project.state} · ${asNumber(project.namespaceCount) ?? 0} 命名空间${
            project.accessible === false ? ' · 仅命名空间聚合' : ''
          }`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
