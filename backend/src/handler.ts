// Lambda entry point — wraps the Express app with serverless-http.
// API Gateway → Lambda → serverless-http → Express → your routes.
// For local dev, use local.ts instead.

import serverless from 'serverless-http';
import app from './app';

export const handler = serverless(app);
