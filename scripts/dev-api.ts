import { serve } from '@hono/node-server';
import { app } from '../src/server/app';

const port = Number(process.env.API_PORT || 3001);

serve(
  {
    fetch: app.fetch,
    port
  },
  (info) => {
    console.log(`[winget-pulse-api] Listening on http://localhost:${info.port}`);
  }
);
