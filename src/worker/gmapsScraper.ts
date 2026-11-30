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

const DETAIL_CONCURRENCY = 8;

function randomDelay(minMs = 150, maxMs = 350): Promise<void> {
  const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveFallbackCoords(
  districtHint: string | null,
  cityHint: string | null,
  bbox: BoundingBox | null
): { lat: number; lng: number } {
  if (bbox) {
    return {
      lat: (bbox.minLat + bbox.maxLat) / 2,
      lng: (bbox.minLng + bbox.maxLng) / 2
    };
  }
  const text = `${districtHint || ''} ${cityHint || ''}`.toLowerCase();
  if (
    text.includes('jogja') ||
    text.includes('yogyakarta') ||
    text.includes('sleman') ||
    text.includes('bantul')
  ) {
    return { lat: -7.7956, lng: 110.3695 };
  }
  if (text.includes('bandung')) {
    return { lat: -6.9175, lng: 107.6191 };
  }
  if (text.includes('surabaya')) {
    return { lat: -7.2575, lng: 112.7521 };
  }
  if (text.includes('semarang')) {
    return { lat: -6.9667, lng: 110.4167 };
  }
  if (text.includes('bali') || text.includes('denpasar')) {
    return { lat: -8.6705, lng: 115.2126 };
  }
  return { lat: -6.2088, lng: 106.8456 };
}

/**
 * Extract coordinates from Google Maps URLs.
 * Prioritizes exact pin coordinates (!3d<lat>!4d<lng>) over viewport center (@<lat>,<lng>).
 */
export function extractCoordsFromMapsUrl(url: string): { lat: number; lng: number } | null {
  const pinMatch = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (pinMatch) {
    const lat = Number.parseFloat(pinMatch[1]);
    const lng = Number.parseFloat(pinMatch[2]);
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) return { lat, lng };
  }

  const atMatch = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (atMatch) {
    const lat = Number.parseFloat(atMatch[1]);
    const lng = Number.parseFloat(atMatch[2]);
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) return { lat, lng };
  }

  const llMatch = url.match(/[?&](?:ll|q)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i);
  if (llMatch) {
    const lat = Number.parseFloat(llMatch[1]);
    const lng = Number.parseFloat(llMatch[2]);
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) return { lat, lng };
  }

  return null;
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

    // Block heavy media assets while keeping scripts/XHR intact for full Google Maps hydration
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') {
        return route.abort();
      }
      return route.continue();
    });

    return context;
  }

  private async openLightweightPage(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      const url = route.request().url();
      if (
        type === 'image' ||
        type === 'media' ||
        type === 'font' ||
        type === 'stylesheet' ||
        url.includes('khms') ||
        url.includes('/vt/')
      ) {
        return route.abort();
      }
      return route.continue();
    });
    return page;
  }

  async scrapeTask(params: {
    batchId: string;
    userId: string;
    taskId: string;
    queryText: string;
    districtHint: string | null;
    cityHint: string | null;
    bbox: BoundingBox | null;
    includeDetails?: boolean;
  }): Promise<{ savedCount: number; rawListCount: number; detectedBbox: BoundingBox | null }> {
    const includeDetails = params.includeDetails !== false;
    const context = await this.createContext();
    const page = await context.newPage();

    try {
      const searchUrl = this.buildSearchUrl(params.queryText, params.bbox);
      logger.info('Navigating to Google Maps search', {
        batchId: params.batchId,
        taskId: params.taskId,
        searchUrl
      });
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 35_000 });
      await randomDelay(800, 1200);

      const consentBtn = page.locator(GMAPS_SELECTORS.consentAcceptButton).first();
      if (await consentBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await consentBtn.click();
        await randomDelay(500, 800);
      }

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

      // Fast in-page JavaScript scroll (matching google-maps-scraper)
      const maxScrolls = 120;
      logger.info('Feed detected, running in-page JS scroll', {
        batchId: params.batchId,
        taskId: params.taskId,
        query: params.queryText,
        maxScrolls
      });

      await page.evaluate(
        async ({ maxScrolls }) => {
          const wrapper = document.querySelector('div[role="feed"]') as HTMLElement | null;
          if (!wrapper) return;

          const endTexts = [
            'Anda telah mencapai akhir daftar',
            "You've reached the end of the list",
            'Tidak ada hasil lain',
            "You've reached the end of the results",
            'No more results'
          ];

          await new Promise<void>((resolve) => {
            let totalHeight = 0;
            const distance = 1500;
            const scrollDelay = 1000;
            let scrolls = 0;
            let stalledChecks = 0;

            const timer = setInterval(async () => {
              scrolls++;
              if (scrolls >= maxScrolls) {
                clearInterval(timer);
                resolve();
                return;
              }

              const text = wrapper.innerText || wrapper.textContent || '';
              if (endTexts.some((t) => text.includes(t))) {
                clearInterval(timer);
                resolve();
                return;
              }

              const scrollHeightBefore = wrapper.scrollHeight;
              wrapper.scrollBy(0, distance);
              totalHeight += distance;

              if (totalHeight >= scrollHeightBefore) {
                totalHeight = 0;
                await new Promise((r) => setTimeout(r, scrollDelay));
                const scrollHeightAfter = wrapper.scrollHeight;
                if (scrollHeightAfter <= scrollHeightBefore) {
                  stalledChecks++;
                  if (stalledChecks >= 3) {
                    clearInterval(timer);
                    resolve();
                  }
                } else {
                  stalledChecks = 0;
                }
              }
            }, 350);
          });
        },
        { maxScrolls }
      );
      await randomDelay(600, 900);

      // Fast card extraction directly from DOM in-page (matching google-maps-scraper card parser)
      const rawFeedItems = await page.evaluate(() => {
        const placeLinks = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
        const items: Array<{
          href: string;
          name: string;
          rating: number;
          reviewsCount: number;
          category: string;
          address: string;
          phoneRaw: string | null;
          websiteRaw: string | null;
        }> = [];
        const seenUrls = new Set<string>();
        const phonePattern = /(?:\+62|62|0|\(0)\s*[\d\s\-().]{6,}/;

        for (const a of placeLinks) {
          const href = (a as HTMLAnchorElement).href;
          if (!href || seenUrls.has(href)) continue;

          const card =
            a.closest('div[role="article"]') ||
            a.parentElement?.parentElement?.parentElement ||
            a.parentElement;
          if (!card) continue;

          let name = '';
          const headline = card.querySelector('div.fontHeadlineSmall, .qBF1Pd');
          if (headline && headline.textContent?.trim()) {
            name = headline.textContent.trim();
          }
          if (!name) {
            name = a.getAttribute('aria-label')?.trim() || '';
          }
          if (!name || name === 'Hasil' || name === 'Results') continue;

          seenUrls.add(href);

          let rating = 0;
          let reviewsCount = 0;

          const ratingEl = card.querySelector(
            'span.fontBodyMedium > span, span[role="img"][aria-label]'
          );
          const ratingAria = ratingEl?.getAttribute('aria-label') || '';
          const mRat = ratingAria.match(/(\d+(?:[.,]\d+)?)/);
          if (mRat) {
            rating = parseFloat(mRat[1].replace(',', '.')) || 0;
          }
          if (rating === 0) {
            const mwSpan = card.querySelector('span.MW4etd');
            if (mwSpan?.textContent) {
              rating = parseFloat(mwSpan.textContent.trim().replace(',', '.')) || 0;
            }
          }

          const mRev =
            ratingAria.match(/(?:bintang|stars?)\s*([\d.,]+)/i) ||
            ratingAria.match(/([\d.,]+)\s*(?:ulasan|reviews?)/i);
          if (mRev) {
            const digits = mRev[1].replace(/[.,\s]/g, '');
            reviewsCount = parseInt(digits, 10) || 0;
          }
          if (reviewsCount === 0) {
            const uySpan = card.querySelector('span.UY7F9');
            if (uySpan?.textContent) {
              const digits = uySpan.textContent.replace(/\D/g, '');
              reviewsCount = parseInt(digits, 10) || 0;
            }
          }

          let category = '';
          let address = '';
          let phoneRaw = '';

          // 1. Structured extraction via card fontBodyMedium metadata
          const bodyDiv = card.querySelector('div.fontBodyMedium');
          if (bodyDiv) {
            const children = Array.from(bodyDiv.children).filter((c) => c instanceof HTMLElement);
            if (children.length > 0) {
              const lastChild = children[children.length - 1];
              const lastChildren = Array.from(lastChild.children).filter((c) => c instanceof HTMLElement);
              if (lastChildren.length > 0) {
                const firstOfLast = (lastChildren[0].textContent || '')
                  .replace(/[\uE000-\uF8FF]+/g, '')
                  .trim();
                const partsFirst = firstOfLast.split('·').map((p) => p.trim()).filter(Boolean);
                if (partsFirst.length > 0) {
                  category = partsFirst[0];
                }
                if (partsFirst.length > 1) {
                  for (const candidate of partsFirst.slice(1)) {
                    if (!candidate.startsWith('Rp') && !candidate.startsWith('$')) {
                      address = candidate;
                      break;
                    }
                  }
                }

                const lastOfLast = (lastChildren[lastChildren.length - 1].textContent || '')
                  .replace(/[\uE000-\uF8FF]+/g, '')
                  .trim();
                const matchPhone = lastOfLast.match(/(?:\+62|62|0|\(0)[\s\-()]*(?:8[1-35-9]|[2-9]\d?)[\s\-().\d]{6,}\d/);
                if (matchPhone) {
                  phoneRaw = matchPhone[0].trim();
                }
              }
            }
          }

          // 2. Fallback scan inside card text if not yet resolved
          if (!category || !phoneRaw) {
            const bodyDivs = Array.from(card.querySelectorAll('div.fontBodyMedium, .W4Efsd'));
            for (const bDiv of bodyDivs) {
              const text = (bDiv.textContent || '').replace(/[\uE000-\uF8FF]+/g, '').trim();
              if (!text) continue;
              const parts = text
                .split('·')
                .map((s) => s.trim())
                .filter(Boolean);
              for (const p of parts) {
                const phoneMatch = p.match(/(?:\+62|62|0|\(0)[\s\-()]*(?:8[1-35-9]|[2-9]\d?)[\s\-().\d]{6,}\d/);
                if (phoneMatch && !phoneRaw) {
                  phoneRaw = phoneMatch[0].trim();
                } else if (
                  !category &&
                  !phoneMatch &&
                  !p.startsWith('Rp') &&
                  !p.startsWith('$') &&
                  p.length < 50 &&
                  !/\d{2,}/.test(p)
                ) {
                  category = p;
                } else if (!address && !p.startsWith('Rp') && !p.startsWith('$') && p !== category && !phoneMatch) {
                  address = p;
                }
              }
            }
          }

          const webEl = card.querySelector(
            'a[data-value="Website"], a[aria-label*="Situs"], a[aria-label*="Website"]'
          ) as HTMLAnchorElement | null;
          const websiteRaw = webEl?.href?.trim() || '';

          items.push({
            href,
            name,
            rating,
            reviewsCount,
            category: category || 'Umum',
            address,
            phoneRaw: phoneRaw || null,
            websiteRaw: websiteRaw || null
          });
        }

        return items;
      });

      await page.close().catch(() => undefined);

      // Stage 2 Detail Enrichment Pool (matching google-maps-scraper)
      if (includeDetails) {
        const itemsToEnrich = rawFeedItems.filter((it) => !it.phoneRaw || !it.websiteRaw);
        if (itemsToEnrich.length > 0) {
          logger.info('Enriching details for items missing phone/website', {
            batchId: params.batchId,
            taskId: params.taskId,
            toEnrich: itemsToEnrich.length,
            concurrency: DETAIL_CONCURRENCY
          });

          let enrichIdx = 0;
          let enrichCancelled = false;

          const workerTabs = await Promise.all(
            Array.from(
              { length: Math.min(DETAIL_CONCURRENCY, itemsToEnrich.length) },
              () => this.openLightweightPage(context)
            )
          );

          await Promise.all(
            workerTabs.map(async (tab) => {
              let processedInTab = 0;
              try {
                while (true) {
                  const idx = enrichIdx++;
                  if (idx >= itemsToEnrich.length || enrichCancelled) break;

                  if (idx % 10 === 0) {
                    const batchState = await prisma.searchBatch.findUnique({
                      where: { id: params.batchId },
                      select: { status: true }
                    });
                    if (batchState?.status === 'cancelled') {
                      enrichCancelled = true;
                      break;
                    }
                  }

                  const targetItem = itemsToEnrich[idx];
                  try {
                    processedInTab++;
                    if (processedInTab > 0 && processedInTab % 25 === 0) {
                      await tab.close().catch(() => undefined);
                      tab = await this.openLightweightPage(context);
                    }

                    await tab.goto(targetItem.href, {
                      waitUntil: 'domcontentloaded',
                      timeout: 12_000
                    });
                    await tab
                      .locator(
                        'button[data-item-id^="phone:"], button[data-item-id^="phone:tel:"], a[data-item-id="authority"], button[data-item-id="address"]'
                      )
                      .first()
                      .waitFor({ state: 'attached', timeout: 2200 })
                      .catch(() => undefined);

                    const phoneLocator = tab
                      .locator(
                        'button[data-item-id^="phone:"], button[data-item-id^="phone:tel:"], button[aria-label*="Telepon:"], button[aria-label*="Phone:"]'
                      )
                      .first();

                    const [phoneBtnId, phoneBtnAria, phoneBtnText, webLink, addrBtn, catBtn] = await Promise.all([
                      phoneLocator.getAttribute('data-item-id', { timeout: 1200 }).catch(() => null),
                      phoneLocator.getAttribute('aria-label', { timeout: 1200 }).catch(() => null),
                      phoneLocator.textContent({ timeout: 1200 }).catch(() => null),
                      tab
                        .locator(
                          'a[data-item-id="authority"], a[data-value="Website"], a[aria-label*="Website"], a[aria-label*="Situs"]'
                        )
                        .first()
                        .getAttribute('href', { timeout: 1200 })
                        .catch(() => null),
                      tab
                        .locator('button[data-item-id="address"]')
                        .first()
                        .textContent({ timeout: 1200 })
                        .catch(() => null),
                      tab
                        .locator('button[jsaction*="category"]')
                        .first()
                        .textContent({ timeout: 1000 })
                        .catch(() => null)
                    ]);

                    let detailPhone = '';
                    if (phoneBtnId) {
                      detailPhone = phoneBtnId.replace(/^phone:tel:/, '').replace(/^phone:/, '').trim();
                    } else if (phoneBtnAria) {
                      detailPhone = phoneBtnAria.replace(/^(?:Telepon|Phone):\s*/i, '').trim();
                    } else if (phoneBtnText) {
                      detailPhone = phoneBtnText.replace(/[\uE000-\uF8FF]+/g, '').trim();
                    }

                    if (detailPhone) {
                      // Authoritative phone from detail page
                      targetItem.phoneRaw = detailPhone;
                    }
                    if (webLink && !targetItem.websiteRaw) {
                      targetItem.websiteRaw = webLink.trim();
                    }
                    if (
                      addrBtn?.trim() &&
                      (!targetItem.address || addrBtn.trim().length > targetItem.address.length)
                    ) {
                      targetItem.address = addrBtn.replace(/[\uE000-\uF8FF]+/g, '').trim();
                    }
                    if (catBtn?.trim()) {
                      targetItem.category = catBtn.replace(/[\uE000-\uF8FF]+/g, '').trim();
                    }
                  } catch (err) {
                    logger.debug('Detail enrichment skipped for item', {
                      name: targetItem.name,
                      error: err instanceof Error ? err.message : String(err)
                    });
                  }
                }
              } finally {
                await tab.close().catch(() => undefined);
              }
            })
          );
        }
      }

      let savedCount = 0;
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;

      for (const item of rawFeedItems) {
        let coords = extractCoordsFromMapsUrl(item.href);
        if (!coords) {
          coords = resolveFallbackCoords(params.districtHint, params.cityHint, params.bbox);
        }

        minLat = Math.min(minLat, coords.lat);
        maxLat = Math.max(maxLat, coords.lat);
        minLng = Math.min(minLng, coords.lng);
        maxLng = Math.max(maxLng, coords.lng);

        const placeId = extractPlaceIdFromMapsUrl(item.href);
        const { district, city } = parseIndonesianAddress(
          item.address,
          params.districtHint,
          params.cityHint
        );

        const linked = await saveScrapedBusinessToBatch({
          batchId: params.batchId,
          userId: params.userId,
          input: {
            gmapsPlaceId: placeId,
            name: item.name,
            category: item.category,
            rating: item.rating,
            reviewsCount: item.reviewsCount,
            phoneRaw: item.phoneRaw,
            website: item.websiteRaw,
            gmapsUrl: item.href,
            district,
            city,
            fullAddress: item.address || `${district}, ${city}`,
            latitude: coords.lat,
            longitude: coords.lng
          }
        });

        if (linked.isNewLink) {
          savedCount += 1;
          await prisma.searchBatch.update({
            where: { id: params.batchId },
            data: { totalFound: { increment: 1 } }
          });
        }
      }

      const detectedBbox: BoundingBox | null =
        Number.isFinite(minLat) && Number.isFinite(maxLat) && minLat < maxLat && minLng < maxLng
          ? { minLat, maxLat, minLng, maxLng, depth: params.bbox?.depth ?? 0 }
          : params.bbox;

      return { savedCount, rawListCount: rawFeedItems.length, detectedBbox };
    } finally {
      await context.close().catch(() => undefined);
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

    // Wait briefly for address element to hydrate if not yet present
    await page
      .locator(GMAPS_SELECTORS.detailAddressButton)
      .first()
      .waitFor({ state: 'attached', timeout: 2000 })
      .catch(() => undefined);

    const phoneLocator = page.locator(GMAPS_SELECTORS.detailPhoneButton).first();

    const [
      categoryRaw,
      ratingRaw,
      reviewsAriaRaw,
      addressRaw,
      phoneBtnId,
      phoneBtnAria,
      phoneBtnText,
      websiteRaw,
      ogImageContent
    ] = await Promise.all([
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
      phoneLocator.getAttribute('data-item-id', { timeout: 1200 }).catch(() => null),
      phoneLocator.getAttribute('aria-label', { timeout: 1200 }).catch(() => null),
      phoneLocator.textContent({ timeout: 1200 }).catch(() => null),
      page
        .locator(GMAPS_SELECTORS.detailWebsiteLink)
        .first()
        .getAttribute('href', { timeout: 1200 })
        .catch(() => null),
      page
        .locator('meta[property="og:image"]')
        .first()
        .getAttribute('content', { timeout: 1000 })
        .catch(() => null)
    ]);

    const category = categoryRaw?.trim() || 'Umum';
    const rating = Number.parseFloat((ratingRaw?.trim() || '0').replace(',', '.')) || 0;
    const reviewsDigits = (reviewsAriaRaw || '').replace(/\D/g, '');
    const reviewsCount = reviewsDigits ? Number.parseInt(reviewsDigits, 10) : 0;
    const addressText = addressRaw?.trim() || '';
    let phoneRaw: string | null = null;
    if (phoneBtnId) {
      phoneRaw = phoneBtnId.replace(/^phone:tel:/, '').replace(/^phone:/, '').trim() || null;
    } else if (phoneBtnAria) {
      phoneRaw = phoneBtnAria.replace(/^(?:Telepon|Phone):\s*/i, '').trim() || null;
    } else if (phoneBtnText) {
      phoneRaw = phoneBtnText.replace(/[\uE000-\uF8FF]+/g, '').trim() || null;
    }
    const website = websiteRaw || null;

    const currentUrl = page.url();
    const coords =
      extractCoordsFromMapsUrl(placeUrl) ??
      extractCoordsFromMapsUrl(currentUrl) ??
      (ogImageContent ? extractCoordsFromMapsUrl(ogImageContent) : null) ??
      resolveFallbackCoords(districtHint, cityHint, null);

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
