import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { textResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({});

export const listEnvironmentsTool: ToolDefinition = {
  name: 'rancher_list_environments',
  title: '列出端点',
  description: '列出已配置的 Rancher 端点。',
  toolset: 'discovery',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx: AppContext) {
    const endpoints = ctx.environments.list().map((endpoint) => ({
      name: endpoint.name,
      label: endpoint.label ?? null,
      baseUrl: endpoint.baseUrl,
      default: endpoint.name === ctx.config.defaultEndpoint,
      aliases: endpoint.aliases,
      hasToken: endpoint.token.length > 0,
      source: endpoint.source,
      defaultCluster: ctx.config.defaultCluster ?? null,
    }));
    const lines = [
      `共 ${endpoints.length} 个端点，默认 ${ctx.config.defaultEndpoint || '(未指定)'}`,
      ...endpoints.map(
        (endpoint) =>
          `- ${endpoint.name}${endpoint.default ? '（默认）' : ''} ${endpoint.baseUrl}${endpoint.label ? ` · ${endpoint.label}` : ''}`,
      ),
    ];
    return textResult(lines.join('\n'), {
      environments: endpoints,
      defaultEndpoint: ctx.config.defaultEndpoint,
      defaultCluster: ctx.config.defaultCluster ?? null,
    });
  },
};
