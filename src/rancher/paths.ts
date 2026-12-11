export function normanPath(path: string): string {
  return `/v3${path.startsWith('/') ? path : `/${path}`}`;
}

export function stevePath(cluster: string, path: string): string {
  return `/k8s/clusters/${encodeURIComponent(cluster)}/v1${path.startsWith('/') ? path : `/${path}`}`;
}

export function nativePath(cluster: string, path: string): string {
  return `/k8s/clusters/${encodeURIComponent(cluster)}/api/v1${path.startsWith('/') ? path : `/${path}`}`;
}

export function encodeSegment(value: string): string {
  if (!value || value.includes('/') || value.includes('..') || value.includes('?') || value.includes('#')) {
    throw new Error(`非法路径段：${value}`);
  }
  return encodeURIComponent(value);
}
