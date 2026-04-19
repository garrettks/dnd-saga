import 'express-async-errors';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { errorHandler } from './middleware/error';
import { router } from './routes';

const app = express();

app.use(cors());
app.use(express.json());
app.use(morgan('dev'));
app.use(
  '/uploads',
  express.static(path.resolve(process.cwd(), process.env.UPLOADS_DIR ?? 'uploads'))
);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/v1', router);

// Must be last — catches errors from all routes
app.use(errorHandler);

export default app;
