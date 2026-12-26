import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env';
import { requireClientHeader } from './middleware/csrf';
import { errorHandler, notFound } from './middleware/error';
import routes from './routes';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Render terminates TLS in front of the app
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.anyOrigin || env.origins.includes(origin)),
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-NPCMS-Client'],
    }),
  );
  app.use(morgan(env.isProd ? 'combined' : 'dev'));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use('/api/v1', requireClientHeader, routes);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
