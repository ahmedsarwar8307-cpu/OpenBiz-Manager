// Netlify Server runs the existing Express API as a long-lived Node application.
// Netlify's CDN serves the Vite build; this server receives /api/* requests only.
import type { Server } from 'node:http';

process.env.NODE_ENV = 'production';
process.env.OPENBIZ_API_ONLY = 'true';
process.env.OPENBIZ_NETLIFY_SERVER = 'true';

const { createServer } = await import('../../server.ts');

export const config = { path: '/api/*' };

export async function startNetlifyServer(port = Number(process.env.PORT) || 3000): Promise<Server> {
  const app = await createServer();
  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, '0.0.0.0');
    server.once('error', reject);
    server.once('listening', () => resolve(server));
  });
}

// Netlify Server expects the entrypoint to start listening on process.env.PORT.
// Vitest imports this module to exercise the exact bootstrap without auto-starting.
if (process.env.VITEST !== 'true') {
  await startNetlifyServer();
}
