// Netlify Server runs the existing Express API as a long-lived Node application.
// Static Vite assets are served by Netlify's CDN; this process handles /api routes only.
process.env.NODE_ENV = 'production';
process.env.OPENBIZ_API_ONLY = 'true';
process.env.OPENBIZ_NETLIFY_SERVER = 'true';

const { createServer } = await import('../../server.ts');
const app = await createServer();

export default app;
