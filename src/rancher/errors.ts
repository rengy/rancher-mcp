export type RancherErrorCode =
  | 'ENV_NOT_FOUND'
  | 'ENV_REQUIRED'
  | 'CLUSTER_NOT_FOUND'
  | 'CLUSTER_AMBIGUOUS'
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_AMBIGUOUS'
  | 'NAMESPACE_NOT_FOUND'
  | 'NAMESPACE_REQUIRED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'RESOURCE_NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED'
  | 'LOGS_UNAVAILABLE'
  | 'CONFIRMATION_INVALID'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'UPSTREAM_ERROR';

export class RancherError extends Error {
  readonly code: RancherErrorCode;
  readonly status?: number;
  readonly hint?: string;
  readonly retryable: boolean;
  readonly endpoint?: string;

  constructor(
    code: RancherErrorCode,
    message: string,
    options: { status?: number; hint?: string; retryable?: boolean; endpoint?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'RancherError';
    this.code = code;
    this.status = options.status;
    this.hint = options.hint;
    this.retryable = options.retryable ?? false;
    this.endpoint = options.endpoint;
  }
}

export function isRancherError(error: unknown): error is RancherError {
  return error instanceof RancherError;
}
