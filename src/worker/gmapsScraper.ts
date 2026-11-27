import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import {
  getFreshBusinessByPlaceId,
  saveScrapedBusinessToBatch,
  type ScrapedBusinessInput
} from '../services/deduplication.js';
import type { BoundingBox } from '../services/locationTiling.js';
import { parseIndonesianAddress } from './addressParser.js';
import { GMAPS_SELECTORS } from './selectors.js';

function randomDelay(minMs = 700, maxMs = 1700): Promise<void> {
  const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function extractCoordsFromMapsUrl(url: string): { lat: number; lng: number } | null {
  const match = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (!match) return null;
  const lat = Number.parseFloat(match[1]);
  const lng = Number.parseFloat(match[2]);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
  return { lat, lng };
}

export function extractPlaceIdFromMapsUrl(url: string): string | null {
  const ftidMatch = url.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
  if (ftidMatch?.[1]) return ftidMatch[1];

  const chMatch = url.match(/!1s(ChIJ[A-Za-z0-9_-]+)/);
  if (chMatch?.[1]) return chMatch[1];

  return null;
}

export class GmapsScraper {
  private browser: Browser | null = null;

  async launch(): Promise<void> {
    if (this.browser) return;
    this.browser = await chromium.launch({
      headless: env.SCRAPER_HEADLESS,
      proxy: env.SCRAPER_PROXY_URL ? { server: env.SCRAPER_PROXY_URL } : undefined,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled'
      ]
    });
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  private async createContext(): Promise<BrowserContext> {
    await this.launch();
    return this.browser!.newContext({
      locale: 'id-ID',
      timezoneId: 'Asia/Jakarta',
      viewport: { width: 1366, height: 900 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    });
  }

  async scrapeTask(params: {
    batchId: string;
    userId: string;
    taskId: string;
    queryText: string;
    districtHint: string | null;
    cityHint: string | null;
    bbox: BoundingBox | null;
  }): Promise<{ savedCount: number; rawListCount: number; detectedBbox: BoundingBox | null }> {
    const context = await this.createContext();
    const page = await context.newPage();

    try {
      const searchUrl = this.buildSearchUrl(params.queryText, params.bbox);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await randomDelay(1200, 2200);

      // Handle consent dialog if shown
      const consentBtn = page.locator(GMAPS_SELECTORS.consentAcceptButton).first();
      if (await consentBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await consentBtn.click();
        await randomDelay(800, 1500);
      }

      // Check for CAPTCHA / unusual traffic block
      const pageContent = await page.content();
      if (/unusual traffic|captcha|not a robot/i.test(pageContent)) {
        throw new Error('CAPTCHA_OR_BLOCKED: Google Maps meminta verifikasi');
      }

      const feedLocator = page.locator(GMAPS_SELECTORS.resultsFeed);
      const feedVisible = await feedLocator.isVisible({ timeout: 12_000 }).catch(() => false);

      if (!feedVisible) {
        // Might have landed directly on a single place page or empty result
        const singleTitle = await page
          .locator(GMAPS_SELECTORS.detailTitle)
          .first()
          .textContent({ timeout: 3000 })
          .catch(() => null);

        if (!singleTitle) {
          return { savedCount: 0, rawListCount: 0, detectedBbox: null };
        }

        const singleInput = await this.extractDetailFromPage(
          page,
          page.url(),
          params.districtHint,
          params.cityHint
        );
        if (singleInput) {
          const saved = await saveScrapedBusinessToBatch({
            batchId: params.batchId,
            userId: params.userId,
            input: singleInput
          });
          return {
            savedCount: saved.isNewLink ? 1 : 0,
            rawListCount: 1,
            detectedBbox: null
          };
        }
        return { savedCount: 0, rawListCount: 0, detectedBbox: null };
      }

      // Scroll until end of list or 3 consecutive scrolls with no new items (PRD 3.2)
      let previousCount = 0;
      let stagnantScrolls = 0;

      while (stagnantScrolls < 3) {
        const endReached = await page
          .locator(GMAPS_SELECTORS.endOfListBanner)
          .isVisible()
          .catch(() => false);
        if (endReached) break;

        await feedLocator.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await randomDelay(1100, 2000);

        const currentCount = await page.locator(GMAPS_SELECTORS.resultCardLink).count();
        if (currentCount === previousCount) {
          stagnantScrolls += 1;
        } else {
          previousCount = currentCount;
          stagnantScrolls = 0;
        }
      }

      const placeUrls = await page
        .locator(GMAPS_SELECTORS.resultCardLink)
        .evaluateAll((els) =>
          els
            .map((el) => (el as HTMLAnchorElement).href)
            .filter((href) => Boolean(href))
        );

      const uniqueUrls = Array.from(new Set(placeUrls));
      let savedCount = 0;
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;

      for (const placeUrl of uniqueUrls) {
        // Respect user cancellation mid-task while preserving already-saved rows
        const batchState = await prisma.searchBatch.findUnique({
          where: { id: params.batchId },
          select: { status: true }
        });
        if (batchState?.status === 'cancelled') {
          break;
        }

        const placeId = extractPlaceIdFromMapsUrl(placeUrl);
        const coordsFromLink = extractCoordsFromMapsUrl(placeUrl);
        if (coordsFromLink) {
          minLat = Math.min(minLat, coordsFromLink.lat);
          maxLat = Math.max(maxLat, coordsFromLink.lat);
          minLng = Math.min(minLng, coordsFromLink.lng);
          maxLng = Math.max(maxLng, coordsFromLink.lng);
        }

        try {
          // Global anti-duplication shortcut: skip scraping detail page if fresh in DB (PRD 3.2)
          const freshExisting = await getFreshBusinessByPlaceId(placeId);
          if (freshExisting) {
            const linked = await saveScrapedBusinessToBatch({
              batchId: params.batchId,
              userId: params.userId,
              input: {
                gmapsPlaceId: freshExisting.gmapsPlaceId,
                name: freshExisting.name,
                category: freshExisting.category,
                rating: freshExisting.rating,
                reviewsCount: freshExisting.reviewsCount,
                phoneRaw: freshExisting.phoneRaw,
                website: freshExisting.website,
                gmapsUrl: freshExisting.gmapsUrl,
                district: freshExisting.district,
                city: freshExisting.city,
                fullAddress: freshExisting.fullAddress,
                latitude: freshExisting.latitude,
                longitude: freshExisting.longitude
              }
            });
            if (linked.isNewLink) savedCount += 1;
            continue;
          }

          await page.goto(placeUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          await randomDelay(800, 1600);

          const detail = await this.extractDetailFromPage(
            page,
            placeUrl,
            params.districtHint,
            params.cityHint
          );
          if (!detail) {
            await prisma.scrapeError.create({
              data: {
                taskId: params.taskId,
                gmapsPlaceId: placeId,
                message: 'Gagal mengekstrak detail bisnis dari halaman Google Maps'
              }
            });
            continue;
          }

          minLat = Math.min(minLat, detail.latitude);
          maxLat = Math.max(maxLat, detail.latitude);
          minLng = Math.min(minLng, detail.longitude);
          maxLng = Math.max(maxLng, detail.longitude);

          const linked = await saveScrapedBusinessToBatch({
            batchId: params.batchId,
            userId: params.userId,
            input: detail
          });
          if (linked.isNewLink) savedCount += 1;
        } catch (err) {
          logger.warn('Failed scraping individual business', {
            batchId: params.batchId,
            taskId: params.taskId,
            placeId: placeId ?? undefined,
            error: err instanceof Error ? err.message : String(err)
          });
          await prisma.scrapeError.create({
            data: {
              taskId: params.taskId,
              gmapsPlaceId: placeId,
              message: err instanceof Error ? err.message : String(err)
            }
          });
        }
      }

      const detectedBbox: BoundingBox | null =
        Number.isFinite(minLat) && Number.isFinite(maxLat) && minLat < maxLat && minLng < maxLng
          ? { minLat, maxLat, minLng, maxLng, depth: params.bbox?.depth ?? 0 }
          : params.bbox;

      return { savedCount, rawListCount: uniqueUrls.length, detectedBbox };
    } finally {
      await context.close();
    }
  }

  private buildSearchUrl(queryText: string, bbox: BoundingBox | null): string {
    const encoded = encodeURIComponent(queryText);
    if (bbox) {
      const centerLat = ((bbox.minLat + bbox.maxLat) / 2).toFixed(6);
      const centerLng = ((bbox.minLng + bbox.maxLng) / 2).toFixed(6);
      const zoom = Math.min(18, 13 + (bbox.depth ?? 1));
      return `https://www.google.com/maps/search/${encoded}/@${centerLat},${centerLng},${zoom}z?hl=id`;
    }
    return `https://www.google.com/maps/search/${encoded}?hl=id`;
  }

  private async extractDetailFromPage(
    page: Page,
    placeUrl: string,
    districtHint: string | null,
    cityHint: string | null
  ): Promise<ScrapedBusinessInput | null> {
    const name = (
      await page
        .locator(GMAPS_SELECTORS.detailTitle)
        .first()
        .textContent({ timeout: 8000 })
        .catch(() => null)
    )?.trim();

    if (!name) return null;

    const category =
      (
        await page
          .locator(GMAPS_SELECTORS.detailCategory)
          .first()
          .textContent({ timeout: 2000 })
          .catch(() => null)
      )?.trim() || 'Umum';

    const ratingText =
      (
        await page
          .locator(GMAPS_SELECTORS.detailRating)
          .first()
          .textContent({ timeout: 2000 })
          .catch(() => null)
      )?.trim() || '0';
    const rating = Number.parseFloat(ratingText.replace(',', '.')) || 0;

    const reviewsAria =
      (
        await page
          .locator(GMAPS_SELECTORS.detailReviews)
          .first()
          .getAttribute('aria-label', { timeout: 2000 })
          .catch(() => null)
      ) || '';
    const reviewsDigits = reviewsAria.replace(/\D/g, '');
    const reviewsCount = reviewsDigits ? Number.parseInt(reviewsDigits, 10) : 0;

    const addressText =
      (
        await page
          .locator(GMAPS_SELECTORS.detailAddressButton)
          .first()
          .textContent({ timeout: 2000 })
          .catch(() => null)
      )?.trim() || '';

    const phoneButtonAttr =
      (await page
        .locator(GMAPS_SELECTORS.detailPhoneButton)
        .first()
        .getAttribute('data-item-id', { timeout: 1500 })
        .catch(() => null)) || '';
    const phoneRaw = phoneButtonAttr.startsWith('phone:tel:')
      ? phoneButtonAttr.replace('phone:tel:', '').trim()
      : null;

    const website =
      (await page
        .locator(GMAPS_SELECTORS.detailWebsiteLink)
        .first()
        .getAttribute('href', { timeout: 1500 })
        .catch(() => null)) || null;

    const currentUrl = page.url();
    const coords =
      extractCoordsFromMapsUrl(currentUrl) ??
      extractCoordsFromMapsUrl(placeUrl) ?? { lat: -6.2, lng: 106.816666 };

    const gmapsPlaceId =
      extractPlaceIdFromMapsUrl(currentUrl) ?? extractPlaceIdFromMapsUrl(placeUrl);

    const { district, city } = parseIndonesianAddress(addressText, districtHint, cityHint);

    return {
      gmapsPlaceId,
      name,
      category,
      rating,
      reviewsCount,
      phoneRaw,
      website,
      gmapsUrl: currentUrl || placeUrl,
      district,
      city,
      fullAddress: addressText || `${district}, ${city}`,
      latitude: coords.lat,
      longitude: coords.lng
    };
  }
}
