import type { Express } from 'express';

let app: Express;
const previousServerlessFlag = process.env.OPENBIZ_SERVERLESS;
process.env.OPENBIZ_SERVERLESS = 'true';

try {
  // Dynamic import is intentional: server.ts must see the serverless flag before
  // its module-level local/Electron listener guard is evaluated.
  const { createServer } = await import('../server.ts');
  app = await createServer();
} finally {
  if (previousServerlessFlag === undefined) {
    delete process.env.OPENBIZ_SERVERLESS;
  } else {
    process.env.OPENBIZ_SERVERLESS = previousServerlessFlag;
  }
}

export default app;
export const config = { api: { bodyParser: false } };
