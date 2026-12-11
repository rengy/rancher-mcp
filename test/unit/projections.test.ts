import { describe, expect, it } from 'vitest';
import {
  projectCluster,
  projectNamespace,
  projectNode,
  projectProject,
  projectRef,
  quotaUsage,
} from '../../src/rancher/projections.js';

describe('projections', () => {
  it('projects a cluster with capacity percentages', () => {
    const cluster = projectCluster({
      id: 'c-demo1',
      name: 'dev',
      state: 'active',
      nodeCount: 61,
      version: { gitVersion: 'v1.34.3' },
      allocatable: { cpu: '908600m', memory: '1886326436Ki' },
      requested: { cpu: '404296m', memory: '1215843622528' },
      created: '2021-03-10T06:50:07Z',
    });
    expect(cluster.kubernetesVersion).toBe('v1.34.3');
    expect(cluster.cpu).toEqual({ allocatable: '908600m', requested: '404296m', percent: 44.5 });
    expect(cluster.memory.percent).toBeCloseTo(62.9, 1);
  });

  it('normalizes project ids from namespace labels and annotations', () => {
    const full = projectRef('c-demo1', {
      metadata: {
        labels: { 'field.cattle.io/projectId': 'p-demo1' },
        annotations: { 'field.cattle.io/projectId': 'c-demo1:p-demo1' },
      },
    });
    expect(full).toEqual({ id: 'c-demo1:p-demo1', shortId: 'p-demo1' });

    const short = projectRef('c-demo1', {
      metadata: { labels: { 'field.cattle.io/projectId': 'p-1' } },
    });
    expect(short).toEqual({ id: 'c-demo1:p-1', shortId: 'p-1' });

    const bareAnnotation = projectRef('c-demo1', {
      metadata: { annotations: { 'field.cattle.io/projectId': 'p-2' } },
    });
    expect(bareAnnotation).toEqual({ id: 'c-demo1:p-2', shortId: 'p-2' });
  });

  it('projects visible and inaccessible projects', () => {
    expect(projectProject({ id: 'c-demo1:p-1', name: '大数据', state: 'active' }, 6, true)).toMatchObject({
      id: 'c-demo1:p-1',
      name: '大数据',
      namespaceCount: 6,
      accessible: true,
    });
    expect(projectProject({ id: 'c-demo1:p-2' }, 3, false)).toMatchObject({
      name: null,
      accessible: false,
      namespaceCount: 3,
    });
  });

  it('projects namespaces and quotas', () => {
    const namespace = projectNamespace(
      {
        metadata: {
          name: 'demo',
          creationTimestamp: '2025-05-27T02:46:52Z',
          annotations: {
            'field.cattle.io/projectId': 'c-demo1:p-demo2',
            'field.cattle.io/resourceQuota': JSON.stringify({
              limit: { requestsCpu: '30000m', requestsMemory: '60000Mi' },
            }),
          },
        },
        status: { phase: 'Active' },
      },
      'c-demo1',
      '大数据事业部',
    );
    expect(namespace).toMatchObject({
      name: 'demo',
      projectId: 'c-demo1:p-demo2',
      projectName: '大数据事业部',
      state: 'Active',
    });
    expect(namespace.quota).toEqual({ requestsCpu: '30000m', requestsMemory: '60000Mi' });
  });

  it('projects node readiness, roles and pressure', () => {
    const node = projectNode({
      metadata: {
        name: 'devx-node00',
        labels: { 'node-role.kubernetes.io/control-plane': '' },
        creationTimestamp: '2021-01-01T00:00:00Z',
      },
      spec: { unschedulable: false },
      status: {
        conditions: [
          { type: 'Ready', status: 'True' },
          { type: 'MemoryPressure', status: 'False' },
        ],
        nodeInfo: { architecture: 'amd64', operatingSystem: 'linux', kubeletVersion: 'v1.34.3' },
        addresses: [{ type: 'InternalIP', address: '10.0.0.1' }],
        capacity: { cpu: '16', memory: '32860468Ki', pods: '110' },
        allocatable: { cpu: '16', memory: '32860468Ki', pods: '110' },
      },
    });
    expect(node).toMatchObject({
      ready: true,
      roles: ['control-plane'],
      pressures: [],
      internalIp: '10.0.0.1',
      architecture: 'amd64',
    });
  });

  it('computes quota usage percentages', () => {
    expect(quotaUsage({ 'limits.cpu': '207700m' }, { 'limits.cpu': '230' })).toEqual({
      'limits.cpu': { hard: '230', used: '207700m', percent: 90.3 },
    });
  });
});
