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

const DETAIL_CONCURRENCY = 3;

function randomDelay(minMs = 150, maxMs = 350): Promise<void> {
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
    const context = await this.browser!.newContext({
      locale: 'id-ID',
      timezoneId: 'Asia/Jakarta',
      viewport: { width: 1280, height: 800 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    });

    // Block heavy assets (images, media, fonts) to speed up Google Maps scraping
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') {
        return route.abort();
      }
      return route.continue();
    });

    return context;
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
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await randomDelay(500, 900);

      // Handle consent dialog if shown
      const consentBtn = page.locator(GMAPS_SELECTORS.consentAcceptButton).first();
      if (await consentBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
        await consentBtn.click();
        await randomDelay(400, 700);
      }

      // Check for CAPTCHA / unusual traffic block
      const pageContent = await page.content();
      if (/unusual traffic|captcha|not a robot/i.test(pageContent)) {
        throw new Error('CAPTCHA_OR_BLOCKED: Google Maps meminta verifikasi');
      }

      const feedLocator = page.locator(GMAPS_SELECTORS.resultsFeed);
      const feedVisible = await feedLocator.isVisible({ timeout: 8_000 }).catch(() => false);

      if (!feedVisible) {
        const singleTitle = await page
          .locator(GMAPS_SELECTORS.detailTitle)
          .first()
          .textContent({ timeout: 2000 })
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
          if (saved.isNewLink) {
            await prisma.searchBatch.update({
              where: { id: params.batchId },
              data: { totalFound: { increment: 1 } }
            });
          }
          return {
            savedCount: saved.isNewLink ? 1 : 0,
            rawListCount: 1,
            detectedBbox: null
          };
        }
        return { savedCount: 0, rawListCount: 0, detectedBbox: null };
      }

      // Fast scroll until end of list or 3 consecutive scrolls with no new items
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
        await randomDelay(450, 750);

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

      let cursor = 0;
      let cancelled = false;

      const processOneUrl = async (detailPage: Page, placeUrl: string) => {
        if (cancelled) return;

        const placeId = extractPlaceIdFromMapsUrl(placeUrl);
        const coordsFromLink = extractCoordsFromMapsUrl(placeUrl);
        if (coordsFromLink) {
          minLat = Math.min(minLat, coordsFromLink.lat);
          maxLat = Math.max(maxLat, coordsFromLink.lat);
          minLng = Math.min(minLng, coordsFromLink.lng);
          maxLng = Math.max(maxLng, coordsFromLink.lng);
        }

        try {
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
            if (linked.isNewLink) {
              savedCount += 1;
              await prisma.searchBatch.update({
                where: { id: params.batchId },
                data: { totalFound: { increment: 1 } }
              });
            }
            return;
          }

          await detailPage.goto(placeUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
          await randomDelay(200, 400);

          const detail = await this.extractDetailFromPage(
            detailPage,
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
            return;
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
          if (linked.isNewLink) {
            savedCount += 1;
            await prisma.searchBatch.update({
              where: { id: params.batchId },
              data: { totalFound: { increment: 1 } }
            });
          }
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
      };

      // Close feed page before opening parallel detail tabs to save memory
      await page.close();

      const workerPages = await Promise.all(
        Array.from({ length: Math.min(DETAIL_CONCURRENCY, Math.max(1, uniqueUrls.length)) }, () =>
          context.newPage()
        )
      );

      await Promise.all(
        workerPages.map(async (detailPage) => {
          while (true) {
            const idx = cursor++;
            if (idx >= uniqueUrls.length || cancelled) break;

            if (idx % 5 === 0) {
              const batchState = await prisma.searchBatch.findUnique({
                where: { id: params.batchId },
                select: { status: true }
              });
              if (batchState?.status === 'cancelled') {
                cancelled = true;
                break;
              }
            }

            await processOneUrl(detailPage, uniqueUrls[idx]);
          }
        })
      );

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
        .textContent({ timeout: 5000 })
        .catch(() => null)
    )?.trim();

    if (!name) return null;

    const [categoryRaw, ratingRaw, reviewsAriaRaw, addressRaw, phoneAttrRaw, websiteRaw] =
      await Promise.all([
        page
          .locator(GMAPS_SELECTORS.detailCategory)
          .first()
          .textContent({ timeout: 1500 })
          .catch(() => null),
        page
          .locator(GMAPS_SELECTORS.detailRating)
          .first()
          .textContent({ timeout: 1500 })
          .catch(() => null),
        page
          .locator(GMAPS_SELECTORS.detailReviews)
          .first()
          .getAttribute('aria-label', { timeout: 1500 })
          .catch(() => null),
        page
          .locator(GMAPS_SELECTORS.detailAddressButton)
          .first()
          .textContent({ timeout: 1500 })
          .catch(() => null),
        page
          .locator(GMAPS_SELECTORS.detailPhoneButton)
          .first()
          .getAttribute('data-item-id', { timeout: 1200 })
          .catch(() => null),
        page
          .locator(GMAPS_SELECTORS.detailWebsiteLink)
          .first()
          .getAttribute('href', { timeout: 1200 })
          .catch(() => null)
      ]);

    const category = categoryRaw?.trim() || 'Umum';
    const rating = Number.parseFloat((ratingRaw?.trim() || '0').replace(',', '.')) || 0;
    const reviewsDigits = (reviewsAriaRaw || '').replace(/\D/g, '');
    const reviewsCount = reviewsDigits ? Number.parseInt(reviewsDigits, 10) : 0;
    const addressText = addressRaw?.trim() || '';
    const phoneAttr = phoneAttrRaw || '';
    const phoneRaw = phoneAttr.startsWith('phone:tel:')
      ? phoneAttr.replace('phone:tel:', '').trim()
      : null;
    const website = websiteRaw || null;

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
