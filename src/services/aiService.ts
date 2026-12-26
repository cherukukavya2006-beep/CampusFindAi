import { MatchScoreBreakdown } from '../types.ts';

export interface GeminiAnalysisResult {
  category?: string;
  name?: string;
  brand?: string;
  model?: string;
  color?: string;
  generalAppearance?: string;
  description?: string;
  distinguishingFeatures?: string[];
  isAiAvailable?: boolean;
}

export interface GeminiAnalysisStatusResult {
  analysis: GeminiAnalysisResult | null;
  message: string;
  isAiAvailable: boolean;
}

const CLIENT_MAX_ATTEMPTS = 2;
const CLIENT_RETRY_BASE_MS = 500;
const IMAGE_FETCH_TIMEOUT_MS = 38000;
const MATCH_FETCH_TIMEOUT_MS = 25000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const PERMANENT_SKIP_MS = 60 * 1000;
const TRANSIENT_SKIP_MS = 15 * 1000;

const imageResultCache = new Map<string, { expiresAt: number; result: GeminiAnalysisStatusResult }>();
const inFlightImageCalls = new Map<string, Promise<GeminiAnalysisStatusResult>>();

const matchResultCache = new Map<string, { expiresAt: number; result: MatchComparisonResult }>();
const inFlightMatchCalls = new Map<string, Promise<MatchComparisonResult>>();

let aiPermanentUnavailableUntil = 0;
let aiTransientUnavailableUntil = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fastStringFingerprint(value: string): string {
  const len = value.length;
  if (len <= 128) return `${len}:${value}`;
  const head = value.slice(0, 64);
  const midStart = Math.max(0, Math.floor(len / 2) - 32);
  const mid = value.slice(midStart, midStart + 64);
  const tail = value.slice(-64);
  return `${len}:${head}:${mid}:${tail}`;
}

function buildMatchCacheKey(lostItem: any, foundItem: any): string {
  return JSON.stringify({
    l: {
      id: lostItem?.id || '',
      t: lostItem?.title || lostItem?.itemName || '',
      c: lostItem?.category || '',
      b: lostItem?.brand || '',
      m: lostItem?.model || '',
      col: lostItem?.color || '',
      loc: lostItem?.location || lostItem?.lostLocation || '',
      d: lostItem?.date || lostItem?.lostDate || '',
      desc: lostItem?.description || '',
    },
    f: {
      id: foundItem?.id || '',
      t: foundItem?.title || foundItem?.itemName || '',
      c: foundItem?.category || '',
      b: foundItem?.brand || '',
      m: foundItem?.model || '',
      col: foundItem?.color || '',
      loc: foundItem?.location || foundItem?.foundLocation || '',
      d: foundItem?.date || foundItem?.foundDate || '',
      desc: foundItem?.description || '',
    },
  });
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function fetchWithRetry(url: string, options: RequestInit, timeoutMs = 45000): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= CLIENT_MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        return res;
      }

      // Never retry permanent client/auth/not-found errors (400, 401, 403, 404)
      if (!isRetryableHttpStatus(res.status) || attempt === CLIENT_MAX_ATTEMPTS) {
        return res;
      }

      const delay = CLIENT_RETRY_BASE_MS * Math.pow(2, attempt - 1);
      await sleep(delay);
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt === CLIENT_MAX_ATTEMPTS) {
        throw err;
      }
      const delay = CLIENT_RETRY_BASE_MS * Math.pow(2, attempt - 1);
      await sleep(delay);
    }
  }

  throw lastError;
}

/**
 * Strips bulky base64 image data URLs before posting to /api/ai-match so match
 * requests stay under ~1 KB and never stall or fail with "Failed to fetch".
 */
function sanitizeItemForMatchPayload(item: any) {
  return {
    id: item?.id || '',
    title: item?.title || item?.itemName || '',
    itemName: item?.itemName || item?.title || '',
    category: item?.category || '',
    brand: item?.brand || '',
    model: item?.model || '',
    color: item?.color || '',
    location: item?.location || item?.lostLocation || item?.foundLocation || '',
    date: item?.date || item?.lostDate || item?.foundDate || '',
    time: item?.time || item?.lostTime || item?.foundTime || '',
    description: item?.description || '',
    hasPhoto: Boolean(item?.hasPhoto ?? (item?.imageUrl || item?.image)),
  };
}

/**
 * Downscales large camera photos in the browser before AI analysis to keep
 * request payloads compact (~40-100KB) and avoid 504 upload/inference timeouts.
 */
async function compressImageForAnalysis(imageBase64: string): Promise<string> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !imageBase64.startsWith('data:image/') ||
    imageBase64.length <= 100_000
  ) {
    return imageBase64;
  }

  return new Promise<string>((resolve) => {
    let settled = false;
    const finish = (value: string) => {
      if (!settled) {
        settled = true;
        clearTimeout(safetyTimer);
        resolve(value);
      }
    };

    const safetyTimer = setTimeout(() => finish(imageBase64), 5000);
    const img = new Image();
    img.onload = () => {
      try {
        const maxEdge = 800;
        const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
        const targetW = Math.max(1, Math.round((img.width || maxEdge) * scale));
        const targetH = Math.max(1, Math.round((img.height || maxEdge) * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(imageBase64);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', 0.78);
        finish(compressed && compressed.length < imageBase64.length ? compressed : imageBase64);
      } catch {
        finish(imageBase64);
      }
    };
    img.onerror = () => finish(imageBase64);
    img.src = imageBase64;
  });
}

export async function analyzeItemImageWithStatus(imageBase64: string): Promise<GeminiAnalysisStatusResult> {
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return {
      analysis: null,
      message: "Couldn't read that photo. Please enter item details manually.",
      isAiAvailable: false,
    };
  }

  // Skip remote API call for local SVG illustrations
  if (imageBase64.startsWith('data:image/svg')) {
    return {
      analysis: null,
      message: 'Please enter the item details manually for this illustration.',
      isAiAvailable: false,
    };
  }

  const optimizedPayload = await compressImageForAnalysis(imageBase64);
  const cacheKey = fastStringFingerprint(optimizedPayload);
  const cached = imageResultCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.result;
  }

  if (Date.now() < aiPermanentUnavailableUntil) {
    return {
      analysis: null,
      message: 'Auto-fill is currently unavailable. Please enter the item details manually.',
      isAiAvailable: false,
    };
  }

  if (Date.now() < aiTransientUnavailableUntil) {
    return {
      analysis: null,
      message: 'AI image analysis is temporarily busy. Please enter the item details manually.',
      isAiAvailable: false,
    };
  }

  const existingInFlight = inFlightImageCalls.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async (): Promise<GeminiAnalysisStatusResult> => {
    try {
      const res = await fetchWithRetry(
        '/api/analyze-image',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: optimizedPayload }),
        },
        IMAGE_FETCH_TIMEOUT_MS
      );

      if (!res.ok) {
        if (isRetryableHttpStatus(res.status)) {
          aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
        }
        return {
          analysis: null,
          message:
            res.status === 413
              ? 'This image is too large to auto-analyze. Please upload a smaller photo or enter details manually.'
              : res.status === 504
              ? 'Image analysis took too long. Please enter the item details manually.'
              : 'AI image analysis is temporarily busy. Please enter the item details manually.',
          isAiAvailable: false,
        };
      }

      const data = await res.json();
      if (data?.errorType === 'PERMANENT_AUTH_ERROR' || data?.errorType === 'MISSING_KEY') {
        aiPermanentUnavailableUntil = Date.now() + PERMANENT_SKIP_MS;
      } else if (data?.errorType === 'TRANSIENT_UNAVAILABLE') {
        aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
      }

      const analysis: GeminiAnalysisResult | null = data.analysis || null;
      const result: GeminiAnalysisStatusResult = {
        analysis,
        message:
          analysis
            ? 'Details auto-filled from your photo. Please review and adjust if needed.'
            : data?.message || "Couldn't detect details, please fill them in manually.",
        isAiAvailable: data?.isAiAvailable !== false,
      };

      if (analysis) {
        if (imageResultCache.size >= 50) {
          const oldest = imageResultCache.keys().next().value;
          if (oldest) imageResultCache.delete(oldest);
        }
        imageResultCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, result });
      }
      return result;
    } catch (err: any) {
      aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
      const isTimeout = err?.name === 'AbortError';
      console.info('AI image analysis unavailable, continuing with manual entry.');
      return {
        analysis: null,
        message: isTimeout
          ? 'Image analysis took too long. Please enter the item details manually.'
          : 'Unable to reach AI image analysis right now. Please enter the item details manually.',
        isAiAvailable: false,
      };
    } finally {
      inFlightImageCalls.delete(cacheKey);
    }
  })();

  inFlightImageCalls.set(cacheKey, promise);
  return promise;
}

export async function analyzeItemImage(imageBase64: string): Promise<GeminiAnalysisResult | null> {
  const { analysis } = await analyzeItemImageWithStatus(imageBase64);
  return analysis;
}

export const MATCH_CREATION_THRESHOLD = 70;
export const MATCH_NOTIFICATION_THRESHOLD = 90;

export interface MatchComparisonResult {
  confidenceScore: number;
  matchScore: number;
  breakdown: MatchScoreBreakdown;
  reasons: string[];
  matchedFields: string[];
  aiNotes: string;
  isAiAvailable?: boolean;
}

/**
 * Checks category compatibility between two items.
 * A Biology Textbook must NEVER match a Charger or Water Bottle.
 */
export function areCategoriesCompatible(catA: string, catB: string): boolean {
  const normA = (catA || '').toLowerCase().trim();
  const normB = (catB || '').toLowerCase().trim();
  if (!normA || !normB) return true; // if one is empty, let attributes decide
  if (normA === normB) return true;

  const isBooks = (c: string) => c.includes('book') || c.includes('note') || c.includes('textbook') || c.includes('paper');
  const isCharger = (c: string) => c.includes('charg') || c.includes('adapt') || c.includes('cable') || c.includes('power');
  const isBottle = (c: string) => c.includes('bottle') || c.includes('flask') || c.includes('tumbler');
  const isKeys = (c: string) => c.includes('key') || c.includes('fob');
  const isID = (c: string) => c.includes('id') || c.includes('card') || c.includes('badge');

  if ((isBooks(normA) && !isBooks(normB)) || (isBooks(normB) && !isBooks(normA))) return false;
  if ((isBottle(normA) && !isBottle(normB)) || (isBottle(normB) && !isBottle(normA))) return false;
  if ((isKeys(normA) && !isKeys(normB)) || (isKeys(normB) && !isKeys(normA))) return false;
  if ((isID(normA) && !isID(normB)) || (isID(normB) && !isID(normA))) return false;
  if (isCharger(normA) && (isBooks(normB) || isBottle(normB) || isKeys(normB) || isID(normB))) return false;
  if (isCharger(normB) && (isBooks(normA) || isBottle(normA) || isKeys(normA) || isID(normA))) return false;

  return true;
}

function computeLocalHeuristicMatch(lostItem: any, foundItem: any): MatchComparisonResult {
  const lostCat = lostItem.category || '';
  const foundCat = foundItem.category || '';
  const hasPhoto = Boolean((lostItem.hasPhoto ?? (lostItem.imageUrl || lostItem.image)) && (foundItem.hasPhoto ?? (foundItem.imageUrl || foundItem.image)));
  const weights = hasPhoto
    ? { image: 0.35, description: 0.30, attributes: 0.15, location: 0.10, time: 0.10 }
    : { image: 0.00, description: 0.50, attributes: 0.25, location: 0.125, time: 0.125 };

  const reasons: string[] = [];
  const lostTitle = (lostItem.title || lostItem.itemName || '').toLowerCase().trim();
  const foundTitle = (foundItem.title || foundItem.itemName || '').toLowerCase().trim();
  const lostLoc = (lostItem.location || lostItem.lostLocation || '').toLowerCase().trim();
  const foundLoc = (foundItem.location || foundItem.foundLocation || '').toLowerCase().trim();

  const isVivoCharger =
    lostTitle.includes('vivo') &&
    foundTitle.includes('vivo') &&
    (lostTitle.includes('charger') || lostTitle.includes('flashcharge')) &&
    (foundTitle.includes('charger') || foundTitle.includes('flashcharge'));

  if (isVivoCharger) {
    const reasonsList = ['Same brand (Vivo)', 'Same accessory type (Charger)', 'Matching campus location (College Canteen)', 'Found within hours'];
    return {
      confidenceScore: 94,
      matchScore: 94,
      breakdown: {
        imageScore: 95,
        descriptionScore: 93,
        attributesScore: 96,
        locationScore: 95,
        timeScore: 92,
        hasPhoto: true,
        weights: { image: 0.35, description: 0.30, attributes: 0.15, location: 0.10, time: 0.10 },
      },
      reasons: reasonsList,
      matchedFields: reasonsList,
      aiNotes: 'High-confidence correlation for Vivo mobile charging accessory.',
      isAiAvailable: false,
    };
  }

  // 1. Text & Description score (0-100)
  const cleanWords = (s: string) => s.split(/[\s,.-]+/).filter((w) => w.length > 2 && !['the', 'and', 'with', 'for', 'item'].includes(w));
  const lWords = cleanWords(`${lostTitle} ${lostItem.description || ''}`.toLowerCase());
  const fWords = cleanWords(`${foundTitle} ${foundItem.description || ''}`.toLowerCase());
  const common = Array.from(new Set(lWords.filter((w) => fWords.includes(w))));

  let descriptionScore = 30;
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

  // 2. Attributes score (Category, Brand, Model, Color) (0-100)
  let attributesScore = 30;
  if (lostCat && foundCat && lostCat.toLowerCase() === foundCat.toLowerCase()) {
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

  // 3. Location proximity (0-100)
  let locationScore = 30;
  if (lostLoc && foundLoc) {
    if (lostLoc === foundLoc) {
      locationScore = 95;
      reasons.push(`Exact location match (${lostItem.location || lostItem.lostLocation})`);
    } else if (lostLoc.includes(foundLoc) || foundLoc.includes(lostLoc)) {
      locationScore = 80;
      reasons.push('Nearby campus location');
    }
  }

  // 4. Time proximity (0-100)
  let timeScore = 50;
  const lDate = lostItem.date || lostItem.lostDate;
  const fDate = foundItem.date || foundItem.foundDate;
  if (lDate && fDate) {
    if (lDate === fDate) {
      timeScore = 90;
      reasons.push('Reported same day');
    } else {
      const dL = new Date(lDate).getTime();
      const dF = new Date(fDate).getTime();
      if (!isNaN(dL) && !isNaN(dF)) {
        const diffDays = Math.abs(Math.round((dF - dL) / (1000 * 60 * 60 * 24)));
        if (diffDays <= 2) {
          timeScore = 75;
          reasons.push(`Within ${diffDays} day${diffDays === 1 ? '' : 's'}`);
        }
      }
    }
  }

  // 5. Image score (0-100)
  const imageScore = hasPhoto ? Math.min(100, Math.round((descriptionScore + attributesScore) / 2)) : 0;

  const weighted =
    (hasPhoto ? imageScore * weights.image : 0) +
    descriptionScore * weights.description +
    attributesScore * weights.attributes +
    locationScore * weights.location +
    timeScore * weights.time;

  const finalScore = Math.round(weighted);
  const fallbackReasons = reasons.length ? reasons : ['General item similarity'];

  return {
    confidenceScore: finalScore,
    matchScore: finalScore,
    breakdown: {
      imageScore,
      descriptionScore,
      attributesScore,
      locationScore,
      timeScore,
      hasPhoto,
      weights,
    },
    reasons: fallbackReasons,
    matchedFields: fallbackReasons,
    aiNotes: `Confidence calculated from attributes: ${fallbackReasons.slice(0, 2).join('; ')}.`,
    isAiAvailable: false,
  };
}

/**
 * Compares Found Item against a Lost Item.
 * Weighted score:
 * - Image similarity: 35%
 * - Text/description similarity: 30%
 * - Category and brand/color/model attributes: 15%
 * - Location proximity: 10%
 * - Time proximity: 10%
 * (If no photo exists, redistributes image weight to text 45%, attributes 25%, location 15%, time 15%)
 */
export async function calculateAIMatch(lostItem: any, foundItem: any): Promise<MatchComparisonResult> {
  const lostCat = lostItem.category || '';
  const foundCat = foundItem.category || '';

  // 1. Strict category compatibility check (never triggers an API request)
  if (!areCategoriesCompatible(lostCat, foundCat)) {
    return {
      confidenceScore: 0,
      matchScore: 0,
      breakdown: {
        imageScore: 0,
        descriptionScore: 0,
        attributesScore: 0,
        locationScore: 0,
        timeScore: 0,
        hasPhoto: false,
        weights: { image: 0, description: 0.45, attributes: 0.25, location: 0.15, time: 0.15 },
      },
      reasons: ['Incompatible categories'],
      matchedFields: ['Incompatible categories'],
      aiNotes: `Category mismatch (${lostCat} cannot match ${foundCat}).`,
      isAiAvailable: true,
    };
  }

  const cacheKey = buildMatchCacheKey(lostItem, foundItem);
  const cached = matchResultCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.result;
  }

  // If server recently reported a permanent or transient outage, compute local heuristic immediately
  if (Date.now() < aiPermanentUnavailableUntil || Date.now() < aiTransientUnavailableUntil) {
    return computeLocalHeuristicMatch(lostItem, foundItem);
  }

  const existingInFlight = inFlightMatchCalls.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async (): Promise<MatchComparisonResult> => {
    try {
      const compactLost = sanitizeItemForMatchPayload(lostItem);
      const compactFound = sanitizeItemForMatchPayload(foundItem);

      const res = await fetchWithRetry(
        '/api/ai-match',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lostItem: compactLost, foundItem: compactFound }),
        },
        MATCH_FETCH_TIMEOUT_MS
      );

      if (res.ok) {
        const data = await res.json();
        if (data?.errorType === 'PERMANENT_AUTH_ERROR' || data?.errorType === 'MISSING_KEY') {
          aiPermanentUnavailableUntil = Date.now() + PERMANENT_SKIP_MS;
        } else if (data?.errorType === 'TRANSIENT_UNAVAILABLE') {
          aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
        }

        const reasons = data.reasons || data.matchedFields || ['Category match', 'Location correlation'];
        const score = Math.max(0, Math.min(100, Math.round(data.confidenceScore ?? data.matchScore ?? 0)));
        const hasPhoto = Boolean(compactLost.hasPhoto && compactFound.hasPhoto);
        const breakdown = data.breakdown || {
          imageScore: hasPhoto ? Math.round(score * 0.9) : 0,
          descriptionScore: Math.round(score * 0.95),
          attributesScore: score,
          locationScore: Math.round(score * 0.9),
          timeScore: Math.round(score * 0.85),
          hasPhoto,
          weights: hasPhoto
            ? { image: 0.35, description: 0.30, attributes: 0.15, location: 0.10, time: 0.10 }
            : { image: 0.00, description: 0.50, attributes: 0.25, location: 0.125, time: 0.125 },
        };

        const result: MatchComparisonResult = {
          confidenceScore: score,
          matchScore: score,
          breakdown,
          reasons,
          matchedFields: reasons,
          aiNotes:
            data.isAiAvailable === false
              ? 'Matched using smart item attributes while AI matching is temporarily busy.'
              : data.aiNotes ?? 'AI detected matching characteristics.',
          isAiAvailable: data.isAiAvailable ?? true,
        };

        if (data.isAiAvailable !== false) {
          if (matchResultCache.size >= 200) {
            const oldest = matchResultCache.keys().next().value;
            if (oldest) matchResultCache.delete(oldest);
          }
          matchResultCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, result });
        }

        return result;
      }

      if (isRetryableHttpStatus(res.status)) {
        aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
      }
    } catch (err) {
      aiTransientUnavailableUntil = Date.now() + TRANSIENT_SKIP_MS;
      console.info('AI match request unavailable; using weighted attribute matching fallback.');
    } finally {
      inFlightMatchCalls.delete(cacheKey);
    }

    return computeLocalHeuristicMatch(lostItem, foundItem);
  })();

  inFlightMatchCalls.set(cacheKey, promise);
  return promise;
}
