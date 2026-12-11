import type { CallToolResult } from '@modelcontextprotocol/server';
import type { AppContext } from '../../app.js';
import { RancherError, type RancherErrorCode } from '../../rancher/errors.js';

export function textResult(text: string, structuredContent?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent ? { structuredContent } : {}),
  } as CallToolResult;
}

export function errorResult(
  code: RancherErrorCode | string,
  message: string,
  hint?: string,
  retryable = false,
): CallToolResult {
  const payload: Record<string, unknown> = { code, message, retryable };
  if (hint) payload.hint = hint;
  const text = hint ? `${code}: ${message}\n提示：${hint}` : `${code}: ${message}`;
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: payload,
  } as CallToolResult;
}

export function toErrorResult(error: unknown, ctx: AppContext): CallToolResult {
  if (error instanceof RancherError) {
    return errorResult(error.code, error.message, error.hint, error.retryable);
  }
  const message = error instanceof Error ? error.message : String(error);
  ctx.logger.error('tool.error', { error: message });
  return errorResult('UPSTREAM_ERROR', message, '设置 RANCHER_MCP_LOG_LEVEL=debug 查看细节');
}
