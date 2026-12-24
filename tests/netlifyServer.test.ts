import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.VITEST = 'true';
process.env.NODE_ENV = 'production';
process.env.OPENBIZ_API_ONLY = 'true';
process.env.OPENBIZ_NETLIFY_SERVER = 'true';

const { config, startNetlifyServer } = await import('../netlify/server/index.ts');

describe('Netlify Server deployment entrypoint', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = await startNetlifyServer(0);
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Netlify test server did not bind to a TCP port.');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('routes only API requests to the long-lived Express server', () => {
    expect(config).toEqual({ path: '/api/*' });
  });

  it('starts listening and serves API health without requiring the static dist directory', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: 'openbiz-manager' });
  });

  it('returns JSON for unknown API endpoints', async () => {
    const response = await fetch(`${baseUrl}/api/not-a-real-route`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'API route not found.' });
  });
});
