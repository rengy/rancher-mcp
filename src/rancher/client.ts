import { readFileSync } from 'node:fs';
import { Agent, type Dispatcher, request } from 'undici';
import type { EndpointConfig } from '../config/schema.js';
import type { Logger } from '../infra/logger.js';
import { redactText } from '../infra/redact.js';
import { RancherError } from './errors.js';

export interface RequestResult<T> {
  data: T;
  status: number;
  bytes: number;
  ms: number;
}

function queryString(query?: Record<string, string | number | boolean | undefined>): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

function buildDispatcher(endpoint: EndpointConfig): Dispatcher | undefined {
  if (endpoint.tls.verify && !endpoint.tls.caFile) return undefined;
  const ca = endpoint.tls.caFile ? readFileSync(endpoint.tls.caFile) : undefined;
  return new Agent({
    connect: {
      rejectUnauthorized: endpoint.tls.verify,
      ...(ca ? { ca } : {}),
    },
  });
}

export class RancherClient {
  private readonly dispatcher?: Dispatcher;

  constructor(
    readonly endpoint: EndpointConfig,
    private readonly logger: Logger,
  ) {
    this.dispatcher = buildDispatcher(endpoint);
  }

  async getJson<T>(
    path: string,
    options: { query?: Record<string, string | number | boolean | undefined>; timeoutMs?: number } = {},
  ): Promise<RequestResult<T>> {
    return this.send<T>(path, options, 'json');
  }

  async getText(
    path: string,
    options: { query?: Record<string, string | number | boolean | undefined>; timeoutMs?: number } = {},
  ): Promise<RequestResult<string>> {
    return this.send<string>(path, options, 'text');
  }

  async patchJson<T>(path: string, body: unknown, timeoutMs?: number): Promise<RequestResult<T>> {
    return this.send<T>(path, { timeoutMs }, 'json', 'PATCH', body);
  }

  async getApiPrefix(): Promise<string> {
    return this.endpoint.apiPrefix ?? '/v3';
  }

  private async send<T>(
    path: string,
    options: { query?: Record<string, string | number | boolean | undefined>; timeoutMs?: number },
    mode: 'json' | 'text',
    method: 'GET' | 'PATCH' = 'GET',
    body?: unknown,
  ): Promise<RequestResult<T>> {
    const apiPrefix = await this.getApiPrefix();
    const requestPath = apiPrefix === '/v3' ? path : path.replace(/^\/v3(?=\/|$)/, apiPrefix);
    const separator = requestPath.includes('?') ? '&' : '?';
    const query = queryString(options.query).replace(/^\?/, '');
    const url = `${this.endpoint.baseUrl}${requestPath}${query ? `${separator}${query}` : ''}`;
    const timeoutMs = options.timeoutMs ?? this.endpoint.timeoutMs;
    const startedAt = Date.now();
    try {
      const response = await request(url, {
        method,
        headers: {
          authorization: `Bearer ${this.endpoint.token}`,
          accept: mode === 'json' ? 'application/json' : 'text/plain, */*',
          ...(body !== undefined ? { 'content-type': 'application/merge-patch+json' } : {}),
          'user-agent': 'rancher-mcp/0.1.0',
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
        ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
      });
      const text = await response.body.text();
      const bytes = Buffer.byteLength(text);
      const ms = Date.now() - startedAt;
      if (response.statusCode >= 400) {
        throw this.mapError(response.statusCode, text);
      }
      if (mode === 'text') {
        return { data: text as T, status: response.statusCode, bytes, ms };
      }
      if (!text) {
        throw new RancherError('UPSTREAM_ERROR', `上游返回空响应：${path}`, {
          status: response.statusCode,
          endpoint: this.endpoint.name,
        });
      }
      try {
        return { data: JSON.parse(text) as T, status: response.statusCode, bytes, ms };
      } catch {
        throw new RancherError('UPSTREAM_ERROR', `上游返回的不是 JSON：${path}`, {
          status: response.statusCode,
          endpoint: this.endpoint.name,
        });
      }
    } catch (error) {
      if (error instanceof RancherError) throw error;
      const ms = Date.now() - startedAt;
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new RancherError('TIMEOUT', `请求超时（${timeoutMs} ms）：${path}`, {
          retryable: true,
          endpoint: this.endpoint.name,
          cause: error,
        });
      }
      this.logger.debug('rancher.request_failed', { path, ms, error: String(error) });
      throw new RancherError('NETWORK_ERROR', `连接 Rancher 失败：${path}`, {
        retryable: true,
        endpoint: this.endpoint.name,
        cause: error,
      });
    }
  }

  private mapError(status: number, text: string): RancherError {
    let message = redactText(text.slice(0, 300));
    try {
      const parsed = JSON.parse(text) as { message?: string; code?: string };
      if (parsed.message) message = redactText(parsed.message);
    } catch {
      // keep raw text
    }
    if (status === 401) {
      return new RancherError('UNAUTHORIZED', `认证失败：${message}`, {
        status,
        hint: '检查 RANCHER_MCP_TOKEN 是否有效或已过期',
        endpoint: this.endpoint.name,
      });
    }
    if (status === 403) {
      return new RancherError('FORBIDDEN', `没有权限：${message}`, { status, endpoint: this.endpoint.name });
    }
    if (status === 404) {
      return new RancherError('RESOURCE_NOT_FOUND', `资源不存在：${message}`, { status, endpoint: this.endpoint.name });
    }
    if (status === 400 || status === 422) {
      return new RancherError('INVALID_ARGUMENT', `请求不合法：${message}`, { status, endpoint: this.endpoint.name });
    }
    return new RancherError('UPSTREAM_ERROR', `上游错误（HTTP ${status}）：${message}`, {
      status,
      retryable: status >= 500 || status === 429,
      endpoint: this.endpoint.name,
    });
  }

  async close(): Promise<void> {
    if (this.dispatcher) await this.dispatcher.close();
  }
}
