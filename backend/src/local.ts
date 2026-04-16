// Local dev entry point — loads .env and starts Express on the configured host.
// Run with: npm run dev
// This file is never deployed to Lambda.

import 'dotenv/config';
import http from 'http';
import app from './app';
import { initRealtimeProvider } from './events';

const PORT = parseInt(process.env.PORT ?? '3001', 10);
const HOST = process.env.BIND_HOST ?? '0.0.0.0';

const server = http.createServer(app);

initRealtimeProvider(server);

server.listen(PORT, HOST, () => {
  const bypassOn = process.env.LOCAL_AUTH_BYPASS === 'true';
  const authProvider = process.env.AUTH_PROVIDER ?? 'cognito';
  const realtimeProvider = process.env.REALTIME_PROVIDER ?? (process.env.DEPLOY_TARGET === 'local' ? 'socket.io' : 'appsync');

  console.log(`\nAPI running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  if (HOST === '0.0.0.0') {
    console.log(`LAN access: http://<your-ip>:${PORT}  (bound to all interfaces)`);
  }
  console.log(`Auth:     ${bypassOn ? 'bypass (no JWT)' : authProvider}`);
  console.log(`Realtime: ${realtimeProvider}`);
  if (bypassOn) {
    console.log(`Acting as: ${process.env.LOCAL_AUTH_DISPLAY_NAME ?? 'Dev User'} (${process.env.LOCAL_AUTH_USER_ID})`);
  }
  console.log(`Health check: http://localhost:${PORT}/health\n`);
});
