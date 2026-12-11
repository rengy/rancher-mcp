import { describe, expect, it } from 'vitest';
import { projectPod, projectWorkload } from '../../src/rancher/runtime.js';

describe('runtime projections', () => {
  it('projects deployment readiness', () => {
    const workload = projectWorkload(
      {
        metadata: { namespace: 'demo', name: 'demo-api', creationTimestamp: '2025-12-01T00:00:00Z' },
        spec: {
          replicas: 3,
          template: { spec: { containers: [{ image: 'demo:1.0.0' }] } },
        },
        status: {
          readyReplicas: 3,
          updatedReplicas: 3,
          availableReplicas: 3,
          unavailableReplicas: 0,
          conditions: [
            { type: 'Available', status: 'True' },
            { type: 'Progressing', status: 'True' },
          ],
        },
      },
      'deployment',
    );
    expect(workload).toMatchObject({
      name: 'demo-api',
      kind: 'deployment',
      ready: 3,
      desired: 3,
      images: ['demo:1.0.0'],
      conditions: { available: true, progressing: true },
    });
  });

  it('projects a CronJob', () => {
    const workload = projectWorkload(
      {
        metadata: { namespace: 'demo', name: 'cleanup' },
        spec: { suspend: false },
        status: { active: [{ name: 'cleanup-1' }], lastScheduleTime: '2026-12-11T10:00:00Z' },
      },
      'cronjob',
    );
    expect(workload).toMatchObject({ active: 1, lastScheduleTime: '2026-12-11T10:00:00Z' });
  });

  it('projects pod readiness, restarts and last termination', () => {
    const pod = projectPod(
      {
        metadata: { namespace: 'demo', name: 'demo-api-0' },
        spec: { nodeName: 'devx-node10', containers: [{ name: 'api' }] },
        status: {
          phase: 'Running',
          podIP: '10.0.0.1',
          containerStatuses: [
            {
              name: 'api',
              ready: true,
              restartCount: 2,
              state: { running: {} },
              lastState: { terminated: { exitCode: 137, reason: 'Error' } },
            },
          ],
        },
      },
      { kind: 'StatefulSet', name: 'demo-api' },
    );
    expect(pod).toMatchObject({
      phase: 'Running',
      ready: '1/1',
      restarts: 2,
      owner: { kind: 'StatefulSet', name: 'demo-api' },
      lastTermination: { exitCode: 137, reason: 'Error' },
    });
  });
});
