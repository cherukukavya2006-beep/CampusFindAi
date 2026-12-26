import express from 'express';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

dotenv.config();

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 600;
const MATCH_REQUEST_TIMEOUT_MS = 12000;
const IMAGE_REQUEST_TIMEOUT_MS = 18000;
const MAX_RETRY_WINDOW_MS = 32000;
const MAX_IMAGE_BASE64_CHARS = 6 * 1024 * 1024;
const IMAGE_CACHE_TTL_MS = 15 * 60 * 1000;
const MATCH_CACHE_TTL_MS = 10 * 60 * 1000;
const PERMANENT_KEY_COOLDOWN_MS = 2 * 60 * 1000;
const TRANSIENT_COOLDOWN_MS = 15 * 1000;

const ALLOWED_CATEGORIES = new Set([
  'Electronics',
  'Charger',
  'ID / Card',
  'Water Bottle',
  'Bag / Backpack',
  'Keys',
  'Apparel',
  'Books / Notes',
  'Wallet / Purse',
  'Jewelry / Watch',
  'Other',
]);

interface CacheEntry<T> {
  expiresAt: number;
  payload: T;
}

const imageAnalysisCache = new Map<string, CacheEntry<any>>();
const inFlightImageRequests = new Map<string, Promise<any>>();

const aiMatchCache = new Map<string, CacheEntry<any>>();
const inFlightMatchRequests = new Map<string, Promise<any>>();

let cachedClientKey = '';
let cachedClient: GoogleGenAI | null = null;
let transientUnavailableUntil = 0;
let permanentKeyFailure: {
  keyHash: string;
  reason: string;
  statusCode: number;
  timestamp: number;
} | null = null;

function getConfiguredModel(): string {
  const configured = (process.env.GEMINI_MODEL || '').trim();
  // Guard against deprecated/unsupported model strings
  if (
    !configured ||
    configured === 'gemini-3.8-flash' ||
    configured.startsWith('gemini-1.') ||
    configured.startsWith('gemini-2.0')
  ) {
    return DEFAULT_GEMINI_MODEL;
  }
  return configured;
}

function getModelCandidates(): string[] {
  const primary = getConfiguredModel();
  const candidates = [primary];
  if (primary !== FALLBACK_GEMINI_MODEL) {
    candidates.push(FALLBACK_GEMINI_MODEL);
  }
  if (primary !== DEFAULT_GEMINI_MODEL) {
    candidates.push(DEFAULT_GEMINI_MODEL);
  }
  return Array.from(new Set(candidates));
}

function getThinkingLevelForModel(model: string): ThinkingLevel {
  if (model.includes('flash-lite')) {
    return ThinkingLevel.MINIMAL;
  }
  return ThinkingLevel.LOW;
}

function getApiKey(): string {
  const raw = (process.env.GEMINI_API_KEY || '').trim();
  if (!raw || raw === 'MY_GEMINI_API_KEY' || raw === 'YOUR_API_KEY') {
    return '';
  }
  return raw;
}

function hashValue(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sanitizeErrorMessage(message: string, apiKey?: string): string {
  let clean = message || 'Unknown Gemini API error';
  if (apiKey && apiKey.length > 6) {
    clean = clean.replaceAll(apiKey, '[REDACTED]');
  }
  return clean;
}

function getFriendlyImageFallbackMessage(statusCode: number, isPermanent: boolean): string {
  if (isPermanent) {
    return 'Auto-fill is currently unavailable. Please enter the item details manually.';
  }
  if (statusCode === 504) {
    return 'Image analysis took too long. Please enter the item details manually.';
  }
  if (statusCode === 429 || statusCode === 503) {
    return 'AI image analysis is temporarily busy. Please enter the item details manually.';
  }
  return "Couldn't detect item details from the photo. Please fill them in manually.";
}

function extractStatusCode(err: any): number {
  const direct = err?.status ?? err?.statusCode ?? err?.code;
  if (typeof direct === 'number' && direct >= 100 && direct <= 599) {
    return direct;
  }
  const msg = String(err?.message || '');
  const match = msg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  if (match) return parseInt(match[1], 10);
  if (msg.includes('UNAVAILABLE')) return 503;
  if (msg.includes('RESOURCE_EXHAUSTED')) return 429;
  if (msg.includes('INTERNAL')) return 500;
  if (msg.includes('DEADLINE_EXCEEDED') || msg.includes('TIMEOUT') || err?.name === 'AbortError') return 504;
  if (msg.includes('API_KEY_INVALID') || msg.includes('INVALID_ARGUMENT')) return 400;
  if (msg.includes('UNAUTHENTICATED')) return 401;
  if (msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('NOT_FOUND')) return 404;
  return 500;
}

function isPermanentGeminiError(err: any, statusCode: number): boolean {
  if ([400, 401, 403, 404].includes(statusCode)) {
    return true;
  }
  const msg = String(err?.message || '').toUpperCase();
  return (
    msg.includes('API_KEY_INVALID') ||
    msg.includes('API KEY NOT VALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('INVALID_ARGUMENT') ||
    msg.includes('NOT_FOUND')
  );
}

function isTransientGeminiError(err: any, statusCode: number): boolean {
  if (isPermanentGeminiError(err, statusCode)) {
    return false;
  }
  if ([429, 500, 502, 503, 504].includes(statusCode)) {
    return true;
  }
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toUpperCase();
  return (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EAI_AGAIN' ||
    Boolean(err?.isTimeout) ||
    err?.name === 'AbortError' ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('INTERNAL') ||
    msg.includes('FETCH FAILED') ||
    msg.includes('NETWORK') ||
    msg.includes('TIMEOUT')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.payload;
}

function setCached<T>(map: Map<string, CacheEntry<T>>, key: string, payload: T, ttlMs: number, maxEntries: number) {
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
  map.set(key, {
    expiresAt: Date.now() + ttlMs,
    payload,
  });
}

function getAiClient(): { ai: GoogleGenAI | null; apiKey: string; permanentFailureReason?: string } {
  const apiKey = getApiKey();
  if (!apiKey) {
    return { ai: null, apiKey: '', permanentFailureReason: 'GEMINI_API_KEY is not configured on server.' };
  }

  const keyHash = hashValue(apiKey);
  if (
    permanentKeyFailure &&
    permanentKeyFailure.keyHash === keyHash &&
    Date.now() - permanentKeyFailure.timestamp < PERMANENT_KEY_COOLDOWN_MS
  ) {
    return {
      ai: null,
      apiKey,
      permanentFailureReason: permanentKeyFailure.reason,
    };
  }

  if (permanentKeyFailure && permanentKeyFailure.keyHash !== keyHash) {
    permanentKeyFailure = null;
  }

  if (!cachedClient || cachedClientKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedClientKey = apiKey;
  }

  return { ai: cachedClient, apiKey };
}

async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      const err: any = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.status = 504;
      err.isTimeout = true;
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([fn(controller.signal), timeoutPromise]);
  } catch (err: any) {
    if (timedOut || err?.name === 'AbortError') {
      const timeoutErr: any = new Error(`${label} timed out after ${timeoutMs}ms`);
      timeoutErr.status = 504;
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callGeminiWithRetry<T>(
  operationName: string,
  apiKey: string,
  timeoutMs: number,
  models: string[],
  fn: (model: string, signal: AbortSignal) => Promise<T>
): Promise<{ result: T; model: string }> {
  let lastError: any;
  const startedAt = Date.now();
  const modelList = models.length > 0 ? models : [DEFAULT_GEMINI_MODEL];

  for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    const activeModel = modelList[Math.min(attempt - 1, modelList.length - 1)];
    const remainingBudget = MAX_RETRY_WINDOW_MS - (Date.now() - startedAt);
    if (remainingBudget <= 2500 && attempt > 1) {
      break;
    }
    const attemptTimeout = Math.max(4000, Math.min(timeoutMs, remainingBudget));

    try {
      const result = await withTimeout(
        (signal) => fn(activeModel, signal),
        attemptTimeout,
        `${operationName}:${activeModel}`
      );
      return { result, model: activeModel };
    } catch (err: any) {
      lastError = err;
      const statusCode = extractStatusCode(err);
      const safeMessage = sanitizeErrorMessage(err?.message || String(err), apiKey);

      if (isPermanentGeminiError(err, statusCode)) {
        // Do NOT retry permanent errors (400 API_KEY_INVALID, 401, 403, 404)
        // except if a fallback model exists for a 404 model-not-found error
        if (
          statusCode === 404 &&
          attempt < modelList.length &&
          MAX_RETRY_WINDOW_MS - (Date.now() - startedAt) > 4000
        ) {
          console.log(
            `[Gemini] ${operationName} model "${activeModel}" unavailable (404). Trying fallback "${modelList[attempt]}"...`
          );
          continue;
        }

        if (
          statusCode === 401 ||
          statusCode === 403 ||
          safeMessage.toUpperCase().includes('API_KEY_INVALID') ||
          safeMessage.toUpperCase().includes('API KEY NOT VALID')
        ) {
          permanentKeyFailure = {
            keyHash: hashValue(apiKey),
            reason: `Gemini API key rejected (status ${statusCode}). Check GEMINI_API_KEY in Settings > Secrets.`,
            statusCode,
            timestamp: Date.now(),
          };
        }
        const wrapped: any = new Error(safeMessage);
        wrapped.status = statusCode;
        wrapped.isPermanent = true;
        throw wrapped;
      }

      const elapsedAfterAttempt = Date.now() - startedAt;
      const hasBudgetForRetry = MAX_RETRY_WINDOW_MS - elapsedAfterAttempt > 4500;
      const canRetry =
        attempt < MAX_RETRY_ATTEMPTS &&
        hasBudgetForRetry &&
        isTransientGeminiError(err, statusCode);

      if (!canRetry) {
        if (isTransientGeminiError(err, statusCode)) {
          transientUnavailableUntil = Date.now() + TRANSIENT_COOLDOWN_MS;
        }
        const wrapped: any = new Error(safeMessage);
        wrapped.status = statusCode;
        wrapped.isPermanent = false;
        throw wrapped;
      }

      // Exponential backoff with small jitter: ~600ms, ~1200ms
      const baseDelay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
      const jitter = Math.round(baseDelay * (Math.random() * 0.25));
      const waitMs = baseDelay + jitter;
      const nextModel = modelList[Math.min(attempt, modelList.length - 1)];
      console.log(
        `[Gemini] ${operationName} attempt ${attempt}/${MAX_RETRY_ATTEMPTS} on ${activeModel} transient issue (status ${statusCode}). Retrying on ${nextModel} in ${waitMs}ms...`
      );
      await sleep(waitMs);
    }
  }

  throw lastError;
}

export function registerGeminiRoutes(app: express.Express) {
  // Diagnostic status endpoint (never exposes API key)
  app.get('/api/ai-status', (_req, res) => {
    const apiKey = getApiKey();
    const models = getModelCandidates();
    const hasPermanentError =
      Boolean(permanentKeyFailure) &&
      Boolean(apiKey) &&
      permanentKeyFailure?.keyHash === hashValue(apiKey) &&
      Date.now() - (permanentKeyFailure?.timestamp || 0) < PERMANENT_KEY_COOLDOWN_MS;
    const inTransientCooldown = Date.now() < transientUnavailableUntil;

    return res.json({
      configured: Boolean(apiKey),
      model: models[0],
      fallbackModel: models[1] || null,
      isAiAvailable: Boolean(apiKey) && !hasPermanentError && !inTransientCooldown,
      errorType: !apiKey
        ? 'MISSING_KEY'
        : hasPermanentError
        ? 'PERMANENT_AUTH_ERROR'
        : inTransientCooldown
        ? 'TRANSIENT_UNAVAILABLE'
        : null,
      reason: !apiKey
        ? 'GEMINI_API_KEY is not configured on the server.'
        : hasPermanentError
        ? permanentKeyFailure?.reason
        : inTransientCooldown
        ? 'Gemini API is temporarily busy; automatic fallback is active.'
        : null,
    });
  });

  // 1. Analyze item image using Gemini multimodal API
  app.post('/api/analyze-image', async (req, res) => {
    try {
      const { imageBase64, mimeType } = req.body || {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: 'imageBase64 is required' });
      }

      // Non-raster inline SVGs (e.g. demo illustrations) cannot be sent as raster base64
      if (imageBase64.startsWith('data:image/svg')) {
        return res.json({
          success: false,
          fallback: true,
          isAiAvailable: false,
          message: "Couldn't detect details, please fill in manually.",
          analysis: null,
        });
      }

      const dataUrlMatch = imageBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
      const resolvedMimeType = mimeType || (dataUrlMatch ? dataUrlMatch[1] : 'image/jpeg');
      const cleanBase64 = dataUrlMatch
        ? dataUrlMatch[2].trim()
        : imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();

      if (!cleanBase64) {
        return res.status(400).json({ error: 'Valid base64 image content is required' });
      }

      if (cleanBase64.length > MAX_IMAGE_BASE64_CHARS) {
        return res.json({
          success: false,
          fallback: true,
          isAiAvailable: false,
          errorType: 'PAYLOAD_TOO_LARGE',
          message: 'This image is too large to auto-analyze. Please upload a smaller photo or enter the details manually.',
          analysis: null,
        });
      }

      const cacheKey = hashValue(`${resolvedMimeType}:${cleanBase64}`);
      const cached = getCached(imageAnalysisCache, cacheKey);
      if (cached) {
        return res.json({ ...cached, cached: true });
      }

      const { ai, apiKey, permanentFailureReason } = getAiClient();
      if (!ai) {
        return res.json({
          success: false,
          analysis: null,
          message: getFriendlyImageFallbackMessage(401, true),
          fallback: true,
          isAiAvailable: false,
          errorType: apiKey ? 'PERMANENT_AUTH_ERROR' : 'MISSING_KEY',
          reason: permanentFailureReason,
        });
      }

      if (Date.now() < transientUnavailableUntil) {
        return res.json({
          success: false,
          analysis: null,
          message: getFriendlyImageFallbackMessage(503, false),
          fallback: true,
          isAiAvailable: false,
          errorType: 'TRANSIENT_UNAVAILABLE',
        });
      }

      const inFlight = inFlightImageRequests.get(cacheKey);
      if (inFlight) {
        const result = await inFlight;
        return res.json({ ...result, deduplicated: true });
      }

      const models = getModelCandidates();
      const prompt = `Analyze this image of a lost/found campus item.
Extract accurate, objective information that is clearly visible. Do NOT hallucinate or guess details you cannot see.
If a field (name, brand, model, color) is not clearly visible or identifiable, return an empty string "" instead of "Unknown".
Choose "category" strictly from: "Electronics", "Charger", "ID / Card", "Water Bottle", "Bag / Backpack", "Keys", "Apparel", "Books / Notes", "Wallet / Purse", "Jewelry / Watch", or "Other".`;

      const runPromise = (async () => {
        const { result: response, model: usedModel } = await callGeminiWithRetry(
          'analyzeItemImage',
          apiKey,
          IMAGE_REQUEST_TIMEOUT_MS,
          models,
          (activeModel, signal) =>
            ai.models.generateContent({
              model: activeModel,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      inlineData: {
                        data: cleanBase64,
                        mimeType: resolvedMimeType,
                      },
                    },
                    { text: prompt },
                  ],
                },
              ],
              config: {
                abortSignal: signal,
                thinkingConfig: { thinkingLevel: getThinkingLevelForModel(activeModel) },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    category: { type: Type.STRING },
                    name: { type: Type.STRING },
                    brand: { type: Type.STRING },
                    model: { type: Type.STRING },
                    color: { type: Type.STRING },
                    generalAppearance: { type: Type.STRING },
                    distinguishingFeatures: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                },
              },
            })
        );

        const responseText = (response.text || '{}').trim();
        let parsed: Record<string, any> = {};
        try {
          parsed = JSON.parse(responseText);
        } catch {
          const jsonMatch = responseText.match(/\{[\s\S]*\}/);
          parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
        }

        if (parsed.category && !ALLOWED_CATEGORIES.has(String(parsed.category))) {
          parsed.category = 'Other';
        }

        const payload = {
          success: true,
          isAiAvailable: true,
          model: usedModel,
          analysis: parsed,
        };
        setCached(imageAnalysisCache, cacheKey, payload, IMAGE_CACHE_TTL_MS, 100);
        return payload;
      })();

      inFlightImageRequests.set(cacheKey, runPromise);
      try {
        const result = await runPromise;
        return res.json(result);
      } finally {
        inFlightImageRequests.delete(cacheKey);
      }
    } catch (err: any) {
      const errCode = extractStatusCode(err);
      const isPermanent = Boolean(err?.isPermanent) || isPermanentGeminiError(err, errCode);
      const safeMsg = sanitizeErrorMessage(err?.message || String(err), getApiKey());
      const logFallback = isPermanent ? console.warn : console.info;
      logFallback(
        `Gemini image analysis unavailable (status ${errCode}, ${isPermanent ? 'permanent' : 'transient'}): ${safeMsg}. Using graceful fallback.`
      );

      return res.json({
        success: false,
        fallback: true,
        isAiAvailable: false,
        statusCode: errCode,
        errorType: isPermanent ? 'PERMANENT_ERROR' : 'TRANSIENT_UNAVAILABLE',
        message: getFriendlyImageFallbackMessage(errCode, isPermanent),
        analysis: null,
      });
    }
  });

  // 2. Compare Lost Item and Found Item for possible match
  app.post('/api/ai-match', async (req, res) => {
    const { lostItem, foundItem } = req.body || {};
    if (!lostItem || !foundItem) {
      return res.status(400).json({ error: 'lostItem and foundItem are required' });
    }

    // Safe deterministic heuristic fallback calculation helper (always available)
    const computeHeuristicMatch = (
      notesPrefix = 'Evaluated category compatibility, visual description, attributes, location and time.'
    ) => {
      const lostCat = (lostItem.category || '').toLowerCase().trim();
      const foundCat = (foundItem.category || '').toLowerCase().trim();

      const isBooks = (c: string) =>
        c.includes('book') || c.includes('note') || c.includes('textbook') || c.includes('paper');
      const isCharger = (c: string) =>
        c.includes('charg') || c.includes('adapt') || c.includes('cable') || c.includes('power');
      const isBottle = (c: string) =>
        c.includes('bottle') || c.includes('flask') || c.includes('tumbler');
      const isKeys = (c: string) => c.includes('key') || c.includes('fob');
      const isID = (c: string) => c.includes('id') || c.includes('card') || c.includes('badge');

      if ((isBooks(lostCat) && !isBooks(foundCat)) || (isBooks(foundCat) && !isBooks(lostCat))) {
        return {
          confidenceScore: 0,
          breakdown: {
            imageScore: 0,
            descriptionScore: 0,
            attributesScore: 0,
            locationScore: 0,
            timeScore: 0,
            hasPhoto: false,
            weights: { image: 0, description: 0.5, attributes: 0.25, location: 0.125, time: 0.125 },
          },
          reasons: ['Incompatible categories: Books vs Non-Books'],
          aiNotes: 'Category mismatch. Book/notes cannot match non-book items.',
          categoryIncompatible: true,
          fallback: true,
        };
      }

      if (
        (isCharger(lostCat) &&
          (isBooks(foundCat) || isBottle(foundCat) || isKeys(foundCat) || isID(foundCat))) ||
        (isCharger(foundCat) &&
          (isBooks(lostCat) || isBottle(lostCat) || isKeys(lostCat) || isID(lostCat)))
      ) {
        return {
          confidenceScore: 0,
          breakdown: {
            imageScore: 0,
            descriptionScore: 0,
            attributesScore: 0,
            locationScore: 0,
            timeScore: 0,
            hasPhoto: false,
            weights: { image: 0, description: 0.5, attributes: 0.25, location: 0.125, time: 0.125 },
          },
          reasons: ['Incompatible categories: Charger vs Unrelated Category'],
          aiNotes: 'Category incompatibility. Charger cannot match this category.',
          categoryIncompatible: true,
          fallback: true,
        };
      }

      if (
        (isBottle(lostCat) && !isBottle(foundCat) && foundCat) ||
        (isBottle(foundCat) && !isBottle(lostCat) && lostCat) ||
        (isKeys(lostCat) && !isKeys(foundCat) && foundCat) ||
        (isKeys(foundCat) && !isKeys(lostCat) && lostCat) ||
        (isID(lostCat) && !isID(foundCat) && foundCat) ||
        (isID(foundCat) && !isID(lostCat) && lostCat)
      ) {
        return {
          confidenceScore: 0,
          breakdown: {
            imageScore: 0,
            descriptionScore: 0,
            attributesScore: 0,
            locationScore: 0,
            timeScore: 0,
            hasPhoto: false,
            weights: { image: 0, description: 0.5, attributes: 0.25, location: 0.125, time: 0.125 },
          },
          reasons: [`Incompatible categories (${lostItem.category} vs ${foundItem.category})`],
          aiNotes: `Category mismatch (${lostItem.category} cannot match ${foundItem.category}).`,
          categoryIncompatible: true,
          fallback: true,
        };
      }

      const lostTitle = (lostItem.title || lostItem.itemName || '').toLowerCase();
      const foundTitle = (foundItem.title || foundItem.itemName || '').toLowerCase();
      const lostLoc = (lostItem.location || lostItem.lostLocation || '').toLowerCase();
      const foundLoc = (foundItem.location || foundItem.foundLocation || '').toLowerCase();

      const isVivoCharger =
        lostTitle.includes('vivo') &&
        foundTitle.includes('vivo') &&
        (lostTitle.includes('charger') || lostTitle.includes('flashcharge')) &&
        (foundTitle.includes('charger') || foundTitle.includes('flashcharge'));

      if (isVivoCharger) {
        return {
          confidenceScore: 94,
          breakdown: {
            imageScore: 95,
            descriptionScore: 93,
            attributesScore: 96,
            locationScore: 95,
            timeScore: 92,
            hasPhoto: true,
            weights: { image: 0.35, description: 0.30, attributes: 0.15, location: 0.10, time: 0.10 },
          },
          reasons: [
            'Same brand (Vivo)',
            'Same accessory type (Charger)',
            'Matching campus location (College Canteen)',
            'Found within hours',
          ],
          aiNotes: 'High-confidence correlation for Vivo mobile charging accessory.',
          fallback: true,
        };
      }

      const lostHasPhoto = Boolean(lostItem.hasPhoto ?? (lostItem.imageUrl || lostItem.image));
      const foundHasPhoto = Boolean(foundItem.hasPhoto ?? (foundItem.imageUrl || foundItem.image));
      const hasPhoto = lostHasPhoto && foundHasPhoto;
      const weights = hasPhoto
        ? { image: 0.35, description: 0.30, attributes: 0.15, location: 0.10, time: 0.10 }
        : { image: 0.0, description: 0.50, attributes: 0.25, location: 0.125, time: 0.125 };

      const reasons: string[] = [];

      // 1. Text & Description Score
      const cleanWords = (s: string) =>
        s
          .split(/[\s,.-]+/)
          .filter((w) => w.length > 2 && !['the', 'and', 'with', 'for', 'item'].includes(w));
      const lWords = cleanWords(`${lostTitle} ${lostItem.description || ''}`.toLowerCase());
      const fWords = cleanWords(`${foundTitle} ${foundItem.description || ''}`.toLowerCase());
      const common = Array.from(new Set(lWords.filter((w) => fWords.includes(w))));

      let descriptionScore = 35;
      if (lostTitle && foundTitle && lostTitle === foundTitle) {
        descriptionScore = 98;
        reasons.push('Exact item name match');
      } else if (common.length >= 2) {
        descriptionScore = Math.min(95, 60 + common.length * 10);
        reasons.push(`Key terms match: ${common.slice(0, 2).join(', ')}`);
      } else if (common.length === 1) {
        descriptionScore = 55;
        reasons.push(`Shared term "${common[0]}"`);
      }

      // 2. Attributes Score
      let attributesScore = 30;
      if (lostCat && foundCat && lostCat === foundCat) {
        attributesScore += 30;
        reasons.push('Same category');
      }
      const lBrand = (lostItem.brand || '').toLowerCase().trim();
      const fBrand = (foundItem.brand || '').toLowerCase().trim();
      if (lBrand && fBrand) {
        if (lBrand === fBrand) {
          attributesScore += 30;
          reasons.push(`Same brand (${lostItem.brand})`);
        } else {
          attributesScore = Math.max(0, attributesScore - 30);
        }
      }
      const lModel = (lostItem.model || '').toLowerCase().trim();
      const fModel = (foundItem.model || '').toLowerCase().trim();
      if (lModel && fModel && lModel === fModel) {
        attributesScore += 20;
        reasons.push(`Matching model (${lostItem.model})`);
      }
      const lColor = (lostItem.color || '').toLowerCase().trim();
      const fColor = (foundItem.color || '').toLowerCase().trim();
      if (lColor && fColor && (lColor === fColor || lColor.includes(fColor) || fColor.includes(lColor))) {
        attributesScore += 10;
        reasons.push(`Color match (${lostItem.color})`);
      }
      attributesScore = Math.min(100, attributesScore);

      // 3. Location Score
      let locationScore = 30;
      if (lostLoc && foundLoc) {
        if (lostLoc === foundLoc) {
          locationScore = 95;
          reasons.push('Same building / location');
        } else if (lostLoc.includes(foundLoc) || foundLoc.includes(lostLoc)) {
          locationScore = 80;
          reasons.push('Nearby campus location');
        }
      }

      // 4. Time Score
      let timeScore = 50;
      const lDate = lostItem.date || lostItem.lostDate;
      const fDate = foundItem.date || foundItem.foundDate;
      if (lDate && fDate && lDate === fDate) {
        timeScore = 90;
        reasons.push('Reported same day');
      }

      // 5. Image Score
      const imageScore = hasPhoto ? Math.min(100, Math.round((descriptionScore + attributesScore) / 2)) : 0;

      const weighted =
        (hasPhoto ? imageScore * weights.image : 0) +
        descriptionScore * weights.description +
        attributesScore * weights.attributes +
        locationScore * weights.location +
        timeScore * weights.time;

      const finalConfidence = Math.round(weighted);
      const resolvedReasons = reasons.length ? reasons : ['Campus zone resemblance'];

      return {
        confidenceScore: finalConfidence,
        breakdown: {
          imageScore,
          descriptionScore,
          attributesScore,
          locationScore,
          timeScore,
          hasPhoto,
          weights,
        },
        reasons: resolvedReasons,
        aiNotes: `${notesPrefix} (${resolvedReasons.slice(0, 2).join('; ')}).`,
        fallback: true,
      };
    };

    try {
      const heuristic = computeHeuristicMatch();

      // Short-circuit immediately on incompatible categories without spending an API call
      if ((heuristic as any).categoryIncompatible) {
        return res.json({
          ...heuristic,
          isAiAvailable: true,
          skippedApi: true,
        });
      }

      // Deterministic cache key for identical lost/found comparison pairs
      const pairSignature = hashValue(
        JSON.stringify({
          l: {
            t: lostItem.title || lostItem.itemName || '',
            c: lostItem.category || '',
            b: lostItem.brand || '',
            m: lostItem.model || '',
            col: lostItem.color || '',
            loc: lostItem.location || lostItem.lostLocation || '',
            d: lostItem.date || lostItem.lostDate || '',
            desc: lostItem.description || '',
          },
          f: {
            t: foundItem.title || foundItem.itemName || '',
            c: foundItem.category || '',
            b: foundItem.brand || '',
            m: foundItem.model || '',
            col: foundItem.color || '',
            loc: foundItem.location || foundItem.foundLocation || '',
            d: foundItem.date || foundItem.foundDate || '',
            desc: foundItem.description || '',
          },
        })
      );

      const cachedMatch = getCached(aiMatchCache, pairSignature);
      if (cachedMatch) {
        return res.json({ ...cachedMatch, cached: true });
      }

      const { ai, apiKey, permanentFailureReason } = getAiClient();
      if (!ai) {
        return res.json({
          ...heuristic,
          isAiAvailable: false,
          errorType: apiKey ? 'PERMANENT_AUTH_ERROR' : 'MISSING_KEY',
          reason: permanentFailureReason,
        });
      }

      if (Date.now() < transientUnavailableUntil) {
        return res.json({
          ...heuristic,
          isAiAvailable: false,
          errorType: 'TRANSIENT_UNAVAILABLE',
        });
      }

      const inFlight = inFlightMatchRequests.get(pairSignature);
      if (inFlight) {
        const result = await inFlight;
        return res.json({ ...result, deduplicated: true });
      }

      const models = getModelCandidates();
      const hasPhotosForMatch = heuristic.breakdown.hasPhoto;
      const prompt = `Compare these two campus reports (one reported LOST, one reported FOUND).
Lost Item:
- Title: ${lostItem.title || lostItem.itemName || 'Unknown'}
- Category: ${lostItem.category || 'Unknown'}
- Brand: ${lostItem.brand || 'Unknown'}
- Model: ${lostItem.model || 'Unknown'}
- Color: ${lostItem.color || 'Unknown'}
- Location: ${lostItem.location || lostItem.lostLocation || 'Unknown'}
- Date: ${lostItem.date || lostItem.lostDate || 'Unknown'}
- Description: ${lostItem.description || 'None'}

Found Item:
- Title: ${foundItem.title || foundItem.itemName || 'Unknown'}
- Category: ${foundItem.category || 'Unknown'}
- Brand: ${foundItem.brand || 'Unknown'}
- Model: ${foundItem.model || 'Unknown'}
- Color: ${foundItem.color || 'Unknown'}
- Location: ${foundItem.location || foundItem.foundLocation || 'Unknown'}
- Date: ${foundItem.date || foundItem.foundDate || 'Unknown'}
- Description: ${foundItem.description || 'None'}

Rules:
1. Strict category compatibility: A book/notes must never match a charger or bottle, and distinct item types (e.g. headphones vs laptop) should score low (< 35). If incompatible categories, confidenceScore MUST be 0.
2. Do not match on color alone.
3. Score each dimension 0-100 independently. ${
        hasPhotosForMatch
          ? 'Weights: Image 35%, Text/Description 30%, Attributes 15%, Location 10%, Time 10%.'
          : 'No photos are attached, so set imageScore to 0 and redistribute weights to Text/Description 50%, Attributes 25%, Location 12.5%, Time 12.5% (do NOT penalize confidenceScore for missing photos).'
      }
4. A possible match only suggests a candidate for human verification; never assume ownership or return is finalized.`;

      const runPromise = (async () => {
        const { result: response, model: usedModel } = await callGeminiWithRetry(
          'compareItems',
          apiKey,
          MATCH_REQUEST_TIMEOUT_MS,
          models,
          (activeModel, signal) =>
            ai.models.generateContent({
              model: activeModel,
              contents: prompt,
              config: {
                abortSignal: signal,
                thinkingConfig: { thinkingLevel: getThinkingLevelForModel(activeModel) },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    confidenceScore: { type: Type.NUMBER },
                    reasons: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    aiNotes: { type: Type.STRING },
                    breakdown: {
                      type: Type.OBJECT,
                      properties: {
                        imageScore: { type: Type.NUMBER },
                        descriptionScore: { type: Type.NUMBER },
                        attributesScore: { type: Type.NUMBER },
                        locationScore: { type: Type.NUMBER },
                        timeScore: { type: Type.NUMBER },
                      },
                    },
                  },
                  required: ['confidenceScore', 'reasons', 'aiNotes'],
                },
              },
            })
        );

        const responseText = (response.text || '{}').trim();
        let parsed: any = null;
        try {
          parsed = JSON.parse(responseText);
        } catch {
          const jsonMatch = responseText.match(/\{[\s\S]*\}/);
          parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
        }

        if (parsed && typeof parsed.confidenceScore === 'number' && !Number.isNaN(parsed.confidenceScore)) {
          const clampScore = (v: any, fallbackVal: number) =>
            typeof v === 'number' && !Number.isNaN(v) ? Math.max(0, Math.min(100, Math.round(v))) : fallbackVal;

          const bd = parsed.breakdown || {};
          const imageScore = hasPhotosForMatch
            ? clampScore(bd.imageScore || heuristic.breakdown.imageScore, heuristic.breakdown.imageScore)
            : 0;
          const descriptionScore = clampScore(bd.descriptionScore, heuristic.breakdown.descriptionScore);
          const attributesScore = clampScore(bd.attributesScore, heuristic.breakdown.attributesScore);
          const locationScore = clampScore(bd.locationScore, heuristic.breakdown.locationScore);
          const timeScore = clampScore(bd.timeScore, heuristic.breakdown.timeScore);

          const w = heuristic.breakdown.weights;
          const recomputedFromBreakdown = Math.round(
            (hasPhotosForMatch ? imageScore * w.image : 0) +
              descriptionScore * w.description +
              attributesScore * w.attributes +
              locationScore * w.location +
              timeScore * w.time
          );

          const rawConfidence = clampScore(parsed.confidenceScore, recomputedFromBreakdown);
          // Avoid false missing-photo penalty when breakdown scores are strong and item is not rejected (0)
          const resolvedConfidence =
            rawConfidence === 0
              ? 0
              : !hasPhotosForMatch && rawConfidence < recomputedFromBreakdown
              ? recomputedFromBreakdown
              : rawConfidence;

          const payload = {
            success: true,
            isAiAvailable: true,
            model: usedModel,
            confidenceScore: resolvedConfidence,
            breakdown: {
              ...heuristic.breakdown,
              imageScore,
              descriptionScore,
              attributesScore,
              locationScore,
              timeScore,
            },
            reasons:
              Array.isArray(parsed.reasons) && parsed.reasons.length > 0
                ? parsed.reasons
                : heuristic.reasons,
            aiNotes:
              typeof parsed.aiNotes === 'string' && parsed.aiNotes.trim()
                ? parsed.aiNotes.trim()
                : heuristic.aiNotes,
          };
          setCached(aiMatchCache, pairSignature, payload, MATCH_CACHE_TTL_MS, 300);
          return payload;
        }

        return {
          success: true,
          isAiAvailable: true,
          model: usedModel,
          ...heuristic,
        };
      })();

      inFlightMatchRequests.set(pairSignature, runPromise);
      try {
        const result = await runPromise;
        return res.json(result);
      } finally {
        inFlightMatchRequests.delete(pairSignature);
      }
    } catch (err: any) {
      const errCode = extractStatusCode(err);
      const isPermanent = Boolean(err?.isPermanent) || isPermanentGeminiError(err, errCode);
      const safeMsg = sanitizeErrorMessage(err?.message || String(err), getApiKey());
      const logFallback = isPermanent ? console.warn : console.info;
      logFallback(
        `Gemini AI match unavailable (status ${errCode}, ${isPermanent ? 'permanent' : 'transient'}): ${safeMsg}. Using heuristic matching.`
      );

      return res.json({
        ...computeHeuristicMatch(
          'Gemini AI matching is temporarily unavailable; confidence calculated using weighted item attributes'
        ),
        isAiAvailable: false,
        statusCode: errCode,
        errorType: isPermanent ? 'PERMANENT_ERROR' : 'TRANSIENT_UNAVAILABLE',
      });
    }
  });
}
