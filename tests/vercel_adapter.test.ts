import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import type { Server } from 'node:http';

describe('Vercel Express serverless adapter', () => {
  let server: Server | undefined;
  let origin = '';

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OPENBIZ_SERVERLESS', 'true');
    const { default: app } = await import('../api/index.ts');
    const expressApp = app as Express;

    await new Promise<void>((resolve, reject) => {
      const instance = expressApp.listen(0, '127.0.0.1', () => resolve());
      instance.once('error', reject);
      server = instance;
    });

    const activeServer = server;
    if (!activeServer) {
      throw new Error('Vercel adapter test server was not created.');
    }
    const address = activeServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Vercel adapter test server did not bind to a TCP port.');
    }
    origin = 'http://127.0.0.1:' + address.port;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
    vi.unstubAllEnvs();
  });

  it('serves the API health route without starting Vite or Express static hosting', async () => {
    const response = await fetch(origin + '/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: 'openbiz-manager' });
  });
});
