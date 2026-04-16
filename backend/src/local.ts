// Local dev entry point — loads .env and starts Express on localhost.
// Run with: npm run dev
// This file is never deployed to Lambda.

import 'dotenv/config';
import app from './app';

const PORT = process.env.PORT ?? 3001;

app.listen(PORT, () => {
  const bypassOn = process.env.LOCAL_AUTH_BYPASS === 'true';
  console.log(`\nAPI running at http://localhost:${PORT}`);
  console.log(`Auth bypass: ${bypassOn ? 'ON (no JWT needed)' : 'OFF (Cognito JWT required)'}`);
  if (bypassOn) {
    console.log(`Acting as: ${process.env.LOCAL_AUTH_DISPLAY_NAME ?? 'Dev User'} (${process.env.LOCAL_AUTH_USER_ID})`);
  }
  console.log(`Health check: http://localhost:${PORT}/health\n`);
});
