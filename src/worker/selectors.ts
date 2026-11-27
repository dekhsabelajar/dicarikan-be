/**
 * Centralized Google Maps DOM selectors so selector updates only require editing this file (PRD 3.2).
 */
export const GMAPS_SELECTORS = {
  searchInput: 'input#searchboxinput',
  resultsFeed: 'div[role="feed"]',
  resultCardLink: 'div[role="feed"] a[href*="/maps/place/"]',
  endOfListBanner:
    'span.HlvSq, div:has-text("Anda telah mencapai akhir daftar"), div:has-text("You\'ve reached the end of the list")',
  detailTitle: 'h1.DUwDvf, h1',
  detailCategory: 'button[jsaction*="category"], button.DkEaL',
  detailRating: 'div.F7nice span[aria-hidden="true"], span.MW4etd',
  detailReviews:
    'div.F7nice span[aria-label*="ulasan"], div.F7nice span[aria-label*="review"], span.UY7F9',
  detailAddressButton:
    'button[data-item-id="address"], button[aria-label*="Alamat:"], button[aria-label*="Address:"]',
  detailPhoneButton:
    'button[data-item-id^="phone:"], button[data-item-id^="phone:tel:"], button[aria-label*="Telepon:"], button[aria-label*="Phone:"]',
  detailWebsiteLink:
    'a[data-item-id="authority"], a[data-value="Website"], a[aria-label*="Website"], a[aria-label*="Situs"]',
  consentAcceptButton:
    'button[aria-label*="Accept all"], button[aria-label*="Terima semua"], button[aria-label*="Setuju semua"], button:has-text("Accept all"), button:has-text("Setuju semua")'
} as const;
