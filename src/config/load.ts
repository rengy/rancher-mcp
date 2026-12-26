import { existsSync, readFileSync } from 'node:fs';
import {
  type AppConfig,
  type ConfigFile,
  configFileSchema,
  DEFAULT_TOOLSETS,
  type EndpointConfig,
  LOG_FORMATS,
  LOG_LEVELS,
  type LogFormat,
  type LogLevel,
  MODES,
  type Mode,
  RESERVED_ENV_NAMES,
  type TlsConfig,
  TOOLSETS,
  type Toolset,
  TRANSPORTS,
  type Transport,
} from './schema.js';
import { resolveToken } from './secrets.js';

export interface ConfigProblem {
  code: string;
  message: string;
  hint?: string;
}

export interface CliOverrides {
  transport?: Transport;
  host?: string;
  port?: number;
  path?: string;
  config?: string;
  env?: string;
  mode?: Mode;
  toolsets?: Toolset[];
  logLevel?: LogLevel;
  logFormat?: LogFormat;
  timeoutMs?: number;
  concurrency?: number;
  defaultCluster?: string;
  authToken?: string;
  authTokenEnv?: string;
  allowedHosts?: string[];
  corsOrigins?: string[];
  allowInsecureHttp?: boolean;
  trustProxy?: boolean;
  tlsInsecure?: boolean;
  caFile?: string;
  noCache?: boolean;
}

export interface LoadedConfig {
  config: AppConfig;
  problems: ConfigProblem[];
  sources: { configFile?: string; endpoints: Record<string, 'env' | 'file' | 'merged'> };
}

const ENV_PREFIX = 'RANCHER_MCP';
const DEFAULTS = {
  transport: 'stdio' as Transport,
  mode: 'read-only' as Mode,
  httpHost: '127.0.0.1',
  httpPort: 8973,
  httpPath: '/mcp',
  timeoutMs: 30_000,
  concurrency: 6,
  maxResponseBytes: 262_144,
  maxListItems: 200,
  logBytes: 262_144,
  cacheTtlMs: 10_000,
  cacheMaxEntries: 300,
  logLevel: 'info' as LogLevel,
  logFormat: 'pretty' as LogFormat,
};

interface Draft {
  name: string;
  label?: string;
  aliases: string[];
  baseUrl?: string;
  defaultCluster?: string;
  token?: string;
  tokenEnv?: string;
  tokenFile?: string;
  tls?: TlsConfig;
  timeoutMs?: number;
  concurrency?: number;
  source: 'env' | 'file' | 'merged';
}

function trimSlash(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function normalizeBaseUrl(value: string, requestedVersion?: string): { baseUrl: string; apiPrefix: string } {
  const trimmed = trimSlash(value);
  const match = /^(.*)\/(v\d+)$/.exec(trimmed);
  if (match?.[1] && match[2]) {
    return { baseUrl: trimSlash(match[1]), apiPrefix: `/${match[2]}` };
  }
  if (requestedVersion && /^v\d+$/.test(requestedVersion)) {
    return { baseUrl: trimmed, apiPrefix: `/${requestedVersion}` };
  }
  return { baseUrl: trimmed, apiPrefix: '/v3' };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function safeUrlForMessage(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return '(非法 URL)';
  }
}

function defaultEndpointEnvName(name: string): string {
  return name === 'default' ? ENV_PREFIX : `${ENV_PREFIX}_${name.toUpperCase()}`;
}

function parseBool(raw: string | undefined, key: string, problems: ConfigProblem[]): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  problems.push({ code: 'CONFIG_ERROR', message: `${key} 不是合法布尔值：${raw}`, hint: '可选 true/false' });
  return undefined;
}

function parseInteger(
  raw: string | undefined,
  key: string,
  min: number,
  max: number,
  problems: ConfigProblem[],
): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push({ code: 'CONFIG_ERROR', message: `${key} 需要 ${min}..${max} 的整数，收到：${raw}` });
    return undefined;
  }
  return value;
}

function parseList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseToolsets(raw: string | undefined, problems: ConfigProblem[]): Toolset[] | undefined {
  const items = parseList(raw);
  if (!items) return undefined;
  const invalid = items.filter((item) => !(TOOLSETS as readonly string[]).includes(item));
  if (invalid.length > 0) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `未知 toolset：${invalid.join(', ')}`,
      hint: `可选：${TOOLSETS.join(' / ')}`,
    });
    return undefined;
  }
  return items as Toolset[];
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function readConfigFile(
  cli: CliOverrides,
  env: NodeJS.ProcessEnv,
  problems: ConfigProblem[],
): { file: ConfigFile; path?: string } {
  const explicit = nonEmpty(cli.config) ?? nonEmpty(env.RANCHER_MCP_CONFIG);
  if (!explicit) return { file: configFileSchema.parse({}) };
  if (!existsSync(explicit)) {
    problems.push({ code: 'CONFIG_ERROR', message: `配置文件不存在：${explicit}` });
    return { file: configFileSchema.parse({}) };
  }
  const path = explicit;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const parsed = configFileSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `配置文件 ${path} 字段 ${issue.path.join('.') || '(root)'}：${issue.message}`,
        });
      }
      return { file: configFileSchema.parse({}) };
    }
    return { file: parsed.data, path };
  } catch (error) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `配置文件 ${path} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    });
    return { file: configFileSchema.parse({}) };
  }
}

function envEndpointName(key: string): string | undefined {
  if (key === `${ENV_PREFIX}_BASE_URL`) return 'default';
  const match = new RegExp(`^${ENV_PREFIX}_([A-Z0-9_]+)_BASE_URL$`).exec(key);
  if (!match?.[1]) return undefined;
  const name = match[1].toLowerCase();
  return RESERVED_ENV_NAMES.has(name) ? undefined : name;
}

export function loadConfig(cli: CliOverrides = {}, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const problems: ConfigProblem[] = [];
  const { file, path } = readConfigFile(cli, env, problems);
  const sources: LoadedConfig['sources'] = { endpoints: {} };
  if (path) sources.configFile = path;

  const filterRaw = parseList(env.RANCHER_MCP_ENVIRONMENTS);
  const filter = filterRaw ? new Set(filterRaw.map((name) => name.toLowerCase())) : undefined;
  const filteredNames = new Set<string>();
  const inFilter = (name: string): boolean => {
    if (!filter) return true;
    const normalized = name.toLowerCase();
    if (filter.has(normalized)) filteredNames.add(normalized);
    return filter.has(normalized);
  };

  const drafts = new Map<string, Draft>();
  for (const [rawName, endpoint] of Object.entries(file.endpoints)) {
    const name = rawName.trim().toLowerCase();
    if (!name) {
      problems.push({ code: 'CONFIG_ERROR', message: '配置文件存在空端点名' });
      continue;
    }
    if (!inFilter(name)) continue;
    if (drafts.has(name)) {
      problems.push({ code: 'CONFIG_ERROR', message: `配置文件端点重名：${name}` });
      continue;
    }
    drafts.set(name, {
      name,
      label: endpoint.label,
      aliases: endpoint.aliases,
      baseUrl: endpoint.baseUrl.trim(),
      defaultCluster: endpoint.defaultCluster,
      token: endpoint.token,
      tokenEnv: endpoint.tokenEnv,
      tokenFile: endpoint.tokenFile,
      tls: endpoint.tls,
      timeoutMs: endpoint.timeoutMs,
      concurrency: endpoint.concurrency,
      source: 'file',
    });
    sources.endpoints[name] = 'file';
  }

  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    const name = envEndpointName(key);
    if (!name) {
      if (key.startsWith(`${ENV_PREFIX}_`) && key.endsWith('_BASE_URL')) {
        const middle = key.slice(ENV_PREFIX.length + 1, -'_BASE_URL'.length).toLowerCase();
        if (RESERVED_ENV_NAMES.has(middle)) {
          problems.push({
            code: 'CONFIG_ERROR',
            message: `${key} 使用了保留端点名 ${middle}，请改用 RANCHER_MCP_BASE_URL 或其它名称`,
          });
        }
      }
      continue;
    }
    if (!inFilter(name)) continue;
    const existing = drafts.get(name);
    const draft: Draft = existing ?? {
      name,
      aliases: name === 'default' ? [] : [name.toUpperCase()],
      source: 'env',
    };
    draft.baseUrl = trimSlash(value);
    draft.token = nonEmpty(env[`${defaultEndpointEnvName(name)}_TOKEN`]) ?? draft.token;
    draft.tokenEnv = nonEmpty(env[`${defaultEndpointEnvName(name)}_TOKEN_ENV`]) ?? draft.tokenEnv;
    draft.tokenFile = nonEmpty(env[`${defaultEndpointEnvName(name)}_TOKEN_FILE`]) ?? draft.tokenFile;
    draft.source = existing ? 'merged' : 'env';
    drafts.set(name, draft);
    sources.endpoints[name] = draft.source;
  }

  // Token-only overrides work even when the endpoint comes from a config file.
  for (const draft of drafts.values()) {
    const prefix = defaultEndpointEnvName(draft.name);
    draft.token = nonEmpty(env[`${prefix}_TOKEN`]) ?? draft.token;
    draft.tokenEnv = nonEmpty(env[`${prefix}_TOKEN_ENV`]) ?? draft.tokenEnv;
    draft.tokenFile = nonEmpty(env[`${prefix}_TOKEN_FILE`]) ?? draft.tokenFile;
  }

  if (filter) {
    for (const name of filter) {
      if (!filteredNames.has(name)) {
        problems.push({ code: 'ENV_NOT_FOUND', message: `RANCHER_MCP_ENVIRONMENTS 中的端点不存在：${name}` });
      }
    }
  }

  const globalTlsInsecure =
    cli.tlsInsecure ?? parseBool(env.RANCHER_MCP_TLS_INSECURE, 'RANCHER_MCP_TLS_INSECURE', problems);
  const globalCaFile = cli.caFile ?? env.RANCHER_MCP_CA_FILE;
  const timeoutMs =
    cli.timeoutMs ??
    parseInteger(env.RANCHER_MCP_TIMEOUT_MS, 'RANCHER_MCP_TIMEOUT_MS', 5_000, 120_000, problems) ??
    DEFAULTS.timeoutMs;
  const concurrency =
    cli.concurrency ??
    parseInteger(env.RANCHER_MCP_CONCURRENCY, 'RANCHER_MCP_CONCURRENCY', 1, 16, problems) ??
    DEFAULTS.concurrency;
  const requestedApiVersion = nonEmpty(env.RANCHER_MCP_API_VERSION)?.toLowerCase();
  if (requestedApiVersion && !/^v\d+$/.test(requestedApiVersion)) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `RANCHER_MCP_API_VERSION 需要形如 v3 / v4 / v5，收到：${requestedApiVersion}`,
    });
  }

  const endpoints: EndpointConfig[] = [];
  for (const draft of drafts.values()) {
    if (!draft.baseUrl) {
      problems.push({
        code: 'MISSING_BASE_URL',
        message: `端点 ${draft.name} 缺少 baseUrl`,
        hint: `设置 ${defaultEndpointEnvName(draft.name)}_BASE_URL 或配置文件 endpoints.${draft.name}.baseUrl`,
      });
      continue;
    }
    let url: URL;
    try {
      url = new URL(draft.baseUrl);
    } catch {
      problems.push({ code: 'INVALID_URL', message: `端点 ${draft.name} 的 baseUrl 不是合法 URL` });
      continue;
    }
    if (url.protocol !== 'https:' && !isLocalHost(url.hostname)) {
      problems.push({
        code: 'INVALID_URL',
        message: `端点 ${draft.name} 必须使用 https（本机地址可用 http）：${safeUrlForMessage(draft.baseUrl)}`,
      });
      continue;
    }
    if (url.username || url.password) {
      problems.push({ code: 'INVALID_URL', message: `端点 ${draft.name} 的 baseUrl 不能包含用户名/密码` });
      continue;
    }

    const resolved = resolveToken({ token: draft.token, tokenEnv: draft.tokenEnv, tokenFile: draft.tokenFile }, env);
    if (resolved.problem) {
      problems.push({
        code: 'MISSING_TOKEN',
        message: `端点 ${draft.name} 的令牌不可用：${resolved.problem}`,
        hint: `设置 ${defaultEndpointEnvName(draft.name)}_TOKEN`,
      });
    } else if (!resolved.token) {
      problems.push({
        code: 'MISSING_TOKEN',
        message: `端点 ${draft.name} 缺少令牌`,
        hint: `设置 ${defaultEndpointEnvName(draft.name)}_TOKEN 或 _TOKEN_FILE`,
      });
    }

    const aliases = [
      ...new Set(
        draft.aliases
          .map((alias) => alias.trim())
          .filter((alias) => alias && alias.toLowerCase() !== draft.name.toLowerCase()),
      ),
    ];
    const normalizedBase = normalizeBaseUrl(draft.baseUrl, requestedApiVersion);
    endpoints.push({
      name: draft.name,
      ...(draft.label ? { label: draft.label } : {}),
      aliases,
      baseUrl: normalizedBase.baseUrl,
      apiPrefix: normalizedBase.apiPrefix,
      ...(draft.defaultCluster ? { defaultCluster: draft.defaultCluster } : {}),
      token: resolved.token ?? '',
      tls: {
        verify: globalTlsInsecure === true ? false : (draft.tls?.verify ?? true),
        ...((globalCaFile ?? draft.tls?.caFile) ? { caFile: globalCaFile ?? draft.tls?.caFile } : {}),
      },
      timeoutMs: draft.timeoutMs ?? timeoutMs,
      concurrency: draft.concurrency ?? concurrency,
      source: draft.source,
    });
  }

  const nameOwners = new Map<string, string>();
  for (const endpoint of endpoints) {
    nameOwners.set(endpoint.name.toLowerCase(), endpoint.name);
    for (const alias of endpoint.aliases) {
      const key = alias.toLowerCase();
      const owner = nameOwners.get(key);
      if (owner && owner !== endpoint.name) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `端点别名冲突：${endpoint.name} 的 ${alias} 已被 ${owner} 使用`,
        });
      } else {
        nameOwners.set(key, endpoint.name);
      }
    }
  }

  const selected = endpoints;

  if (selected.length === 0) {
    problems.push({
      code: 'MISSING_BASE_URL',
      message: '没有可用的 Rancher 端点',
      hint: '设置 RANCHER_MCP_BASE_URL 与 RANCHER_MCP_TOKEN，或提供配置文件',
    });
  }

  const requestedRaw = nonEmpty(cli.env) ?? nonEmpty(env.RANCHER_MCP_DEFAULT_ENV) ?? nonEmpty(file.defaultEndpoint);
  const requestedDefault = requestedRaw
    ? selected.find(
        (endpoint) =>
          endpoint.name.toLowerCase() === requestedRaw.toLowerCase() ||
          endpoint.aliases.some((alias) => alias.toLowerCase() === requestedRaw.toLowerCase()),
      )?.name
    : undefined;
  const fallback = selected.some((endpoint) => endpoint.name === 'default')
    ? 'default'
    : selected.length === 1
      ? selected[0]?.name
      : undefined;
  const defaultEndpoint = requestedDefault ?? fallback;
  if (requestedRaw && !requestedDefault) {
    problems.push({
      code: 'ENV_NOT_FOUND',
      message: `默认端点不存在：${requestedRaw}`,
      hint: `可选：${selected.map((endpoint) => endpoint.name).join(', ') || '(无)'}`,
    });
  }
  if (!defaultEndpoint && selected.length > 1) {
    problems.push({
      code: 'ENV_REQUIRED',
      message: '存在多个端点但未指定默认端点',
      hint: '设置 RANCHER_MCP_DEFAULT_ENV',
    });
  } else if (!selected.some((endpoint) => endpoint.name === defaultEndpoint)) {
    problems.push({
      code: 'ENV_NOT_FOUND',
      message: `默认端点不存在：${defaultEndpoint}`,
      hint: `可选：${selected.map((endpoint) => endpoint.name).join(', ') || '(无)'}`,
    });
  }

  const transportRaw = cli.transport ?? nonEmpty(env.RANCHER_MCP_TRANSPORT) ?? file.transport ?? DEFAULTS.transport;
  if (!(TRANSPORTS as readonly string[]).includes(transportRaw)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知 transport：${transportRaw}` });
  }
  const modeRaw = cli.mode ?? nonEmpty(env.RANCHER_MCP_MODE) ?? file.mode ?? DEFAULTS.mode;
  if (!(MODES as readonly string[]).includes(modeRaw)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知 mode：${modeRaw}`, hint: MODES.join(' / ') });
  }
  const toolsets =
    cli.toolsets ?? parseToolsets(nonEmpty(env.RANCHER_MCP_TOOLSETS), problems) ?? file.toolsets ?? DEFAULT_TOOLSETS;

  const maxResponseBytes =
    parseInteger(env.RANCHER_MCP_MAX_RESPONSE_BYTES, 'RANCHER_MCP_MAX_RESPONSE_BYTES', 65_536, 1_048_576, problems) ??
    file.limits?.maxResponseBytes ??
    DEFAULTS.maxResponseBytes;
  const maxListItems =
    parseInteger(env.RANCHER_MCP_MAX_LIST_ITEMS, 'RANCHER_MCP_MAX_LIST_ITEMS', 1, 5_000, problems) ??
    file.limits?.maxListItems ??
    DEFAULTS.maxListItems;
  const logBytes =
    parseInteger(env.RANCHER_MCP_LOG_BYTES, 'RANCHER_MCP_LOG_BYTES', 1_024, 1_048_576, problems) ??
    file.limits?.logBytes ??
    DEFAULTS.logBytes;
  const cacheTtlMs = cli.noCache
    ? 0
    : (parseInteger(env.RANCHER_MCP_CACHE_TTL_MS, 'RANCHER_MCP_CACHE_TTL_MS', 0, 300_000, problems) ??
      file.cache?.ttlMs ??
      DEFAULTS.cacheTtlMs);
  const cacheMaxEntries = file.cache?.maxEntries ?? DEFAULTS.cacheMaxEntries;

  const logLevel =
    cli.logLevel ??
    (nonEmpty(env.RANCHER_MCP_LOG_LEVEL) as LogLevel | undefined) ??
    file.log?.level ??
    DEFAULTS.logLevel;
  if (!(LOG_LEVELS as readonly string[]).includes(logLevel)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知日志级别：${logLevel}`, hint: LOG_LEVELS.join(' / ') });
  }
  const logFormat =
    cli.logFormat ??
    (nonEmpty(env.RANCHER_MCP_LOG_FORMAT) as LogFormat | undefined) ??
    file.log?.format ??
    DEFAULTS.logFormat;
  if (!(LOG_FORMATS as readonly string[]).includes(logFormat)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知日志格式：${logFormat}`, hint: LOG_FORMATS.join(' / ') });
  }

  const httpPort =
    cli.port ??
    parseInteger(env.RANCHER_MCP_HTTP_PORT, 'RANCHER_MCP_HTTP_PORT', 1, 65_535, problems) ??
    file.http?.port ??
    DEFAULTS.httpPort;
  const httpPath = cli.path ?? nonEmpty(env.RANCHER_MCP_HTTP_PATH) ?? file.http?.path ?? DEFAULTS.httpPath;
  if (!httpPath.startsWith('/')) {
    problems.push({ code: 'CONFIG_ERROR', message: `HTTP path 必须以 / 开头：${httpPath}` });
  }

  const httpHost = nonEmpty(cli.host) ?? nonEmpty(env.RANCHER_MCP_HTTP_HOST) ?? file.http?.host ?? DEFAULTS.httpHost;
  const httpAuthToken =
    nonEmpty(cli.authToken) ??
    nonEmpty(env.RANCHER_MCP_HTTP_TOKEN) ??
    nonEmpty(env.RANCHER_MCP_AUTH_TOKEN) ??
    nonEmpty(file.http?.authToken);
  const httpAuthTokenEnv =
    nonEmpty(cli.authTokenEnv) ?? nonEmpty(env.RANCHER_MCP_HTTP_TOKEN_ENV) ?? nonEmpty(file.http?.authTokenEnv);
  const httpAuthTokenEnvValue = httpAuthTokenEnv ? nonEmpty(env[httpAuthTokenEnv]) : undefined;
  if (!httpAuthToken && httpAuthTokenEnv && !httpAuthTokenEnvValue) {
    problems.push({
      code: 'MISSING_HTTP_TOKEN',
      message: `RANCHER_MCP_HTTP_TOKEN_ENV 指向的变量 ${httpAuthTokenEnv} 为空或不存在`,
      hint: '设置该变量，或改用 --auth-token',
    });
  }
  const allowInsecureHttp =
    cli.allowInsecureHttp ??
    parseBool(env.RANCHER_MCP_HTTP_ALLOW_INSECURE, 'RANCHER_MCP_HTTP_ALLOW_INSECURE', problems) ??
    file.http?.allowInsecureHttp ??
    false;
  if (!isLocalHost(httpHost) && !httpAuthToken && !httpAuthTokenEnvValue && !allowInsecureHttp) {
    problems.push({
      code: 'MISSING_HTTP_TOKEN',
      message: `非回环地址 ${httpHost} 需要 HTTP 鉴权`,
      hint: '设置 RANCHER_MCP_HTTP_TOKEN，或显式 --allow-insecure-http',
    });
  }
  const defaultCluster =
    nonEmpty(cli.defaultCluster) ??
    nonEmpty(env.RANCHER_MCP_DEFAULT_CLUSTER) ??
    nonEmpty(file.defaultCluster) ??
    selected.find((endpoint) => endpoint.name === defaultEndpoint)?.defaultCluster;

  const config: AppConfig = {
    transport: transportRaw as Transport,
    mode: modeRaw as Mode,
    toolsets,
    endpoints: selected,
    defaultEndpoint: defaultEndpoint ?? '',
    ...(defaultCluster ? { defaultCluster } : {}),
    http: {
      host: httpHost,
      port: httpPort,
      path: httpPath,
      ...(httpAuthToken ? { authToken: httpAuthToken } : {}),
      ...(httpAuthTokenEnv ? { authTokenEnv: httpAuthTokenEnv } : {}),
      allowedHosts: cli.allowedHosts ?? parseList(env.RANCHER_MCP_HTTP_ALLOWED_HOSTS) ?? file.http?.allowedHosts ?? [],
      corsOrigins: cli.corsOrigins ?? parseList(env.RANCHER_MCP_HTTP_CORS_ORIGINS) ?? file.http?.corsOrigins ?? [],
      allowInsecureHttp,
      trustProxy:
        cli.trustProxy ??
        parseBool(env.RANCHER_MCP_HTTP_TRUST_PROXY, 'RANCHER_MCP_HTTP_TRUST_PROXY', problems) ??
        file.http?.trustProxy ??
        false,
    },
    limits: { maxResponseBytes, maxListItems, logBytes },
    cache: { ttlMs: cacheTtlMs, maxEntries: cacheMaxEntries },
    log: { level: logLevel, format: logFormat },
  };

  return { config, problems, sources };
}
