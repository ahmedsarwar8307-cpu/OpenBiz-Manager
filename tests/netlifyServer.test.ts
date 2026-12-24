import { createServer as createHttpServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'production';
process.env.OPENBIZ_API_ONLY = 'true';

const { createServer } = await import('../server.ts');

describe('Netlify API-only server mode', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = await createServer();
    server = createHttpServer(app);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('serves API health without requiring the static dist directory', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
  });

  it('does not serve or require local SPA files from the API process', async () => {
    const response = await fetch(`${baseUrl}/`);
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('returns JSON for unknown API endpoints', async () => {
    const response = await fetch(`${baseUrl}/api/not-a-real-route`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'API route not found.' });
  });
});
