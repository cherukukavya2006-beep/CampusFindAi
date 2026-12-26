import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerGeminiRoutes } from './server/gemini.ts';
import { registerEmailRoutes } from './server/email.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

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

// Register Gemini AI endpoints
registerGeminiRoutes(app);

// Register Email notification endpoint (Email only)
registerEmailRoutes(app);

// In production, serve static built files from dist
const distPath = path.join(__dirname, 'dist');
app.use(express.static(distPath));

// For SPA routing, send index.html for all non-API requests
app.get('*', (req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`CampusFind AI Server running on port ${PORT}`);
});
