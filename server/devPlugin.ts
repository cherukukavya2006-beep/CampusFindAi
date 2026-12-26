import type { Plugin } from 'vite';
import express from 'express';
import dotenv from 'dotenv';
import { registerGeminiRoutes } from './gemini.ts';
import { registerEmailRoutes } from './email.ts';

dotenv.config();

export function geminiDevServerPlugin(): Plugin {
  return {
    name: 'gemini-dev-server-plugin',
    configureServer(server) {
      const app = express();
      app.use(express.json({ limit: '25mb' }));
      app.use(express.urlencoded({ extended: true, limit: '25mb' }));

      // Return clean JSON errors for oversized or malformed request bodies
      app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (err && req.path.startsWith('/api/')) {
          if (err.type === 'entity.too.large' || err.status === 413) {
            return res.status(413).json({
              success: false,
              fallback: true,
              isAiAvailable: false,
              message: 'Uploaded photo is too large. Please try a smaller image or enter details manually.',
            });
          }
          return res.status(400).json({
            success: false,
            fallback: true,
            message: 'Could not process the request payload. Please try again.',
          });
        }
        return next(err);
      });

      registerGeminiRoutes(app);
      registerEmailRoutes(app);

      // Mount express app into Vite connect middleware
      server.middlewares.use(app);
    },
  };
}
