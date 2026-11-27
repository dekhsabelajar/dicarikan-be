/**
 * Centralized Google Maps DOM selectors so selector updates only require editing this file (PRD 3.2).
 */
export const GMAPS_SELECTORS = {
  searchInput: 'input#searchboxinput',
  resultsFeed: 'div[role="feed"]',
  resultCardLink: 'div[role="feed"] a.hfpxzc',
  endOfListBanner: 'span.HlvSq',
  detailTitle: 'h1.DUwDvf',
  detailCategory: 'button[jsaction*="category"]',
  detailRating: 'div.F7nice span[aria-hidden="true"]',
  detailReviews: 'div.F7nice span[aria-label*="ulasan"], div.F7nice span[aria-label*="review"]',
  detailAddressButton: 'button[data-item-id="address"]',
  detailPhoneButton: 'button[data-item-id^="phone:tel:"]',
  detailWebsiteLink: 'a[data-item-id="authority"]',
  consentAcceptButton: 'button[aria-label*="Accept all"], button[aria-label*="Terima semua"]'
} as const;
