import { genericDomains } from '../lib/config.js';

/**
 * Extract custom domain from a website URL, returning null if empty, invalid,
 * or belonging to a generic/social/marketplace domain list.
 */
export function extractCustomDomain(website: string | null | undefined): string | null {
  if (!website) return null;
  const trimmed = website.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let hostname: string;
  try {
    hostname = new URL(candidate).hostname.toLowerCase();
  } catch {
    return null;
  }

  if (hostname.startsWith('www.')) {
    hostname = hostname.slice(4);
  }

  if (!hostname || !hostname.includes('.')) {
    return null;
  }

  const isGeneric = genericDomains.some(
    (generic) => hostname === generic || hostname.endsWith(`.${generic}`)
  );

  return isGeneric ? null : hostname;
}

export function hasCustomWebsite(website: string | null | undefined): boolean {
  return extractCustomDomain(website) !== null;
}
