export interface NormalizedPhone {
  phoneRaw: string | null;
  phoneE164: string | null;
  phoneIsMobile: boolean;
}

/**
 * Normalize Indonesian phone numbers per PRD 3.5:
 * - Strip spaces, hyphens, parentheses, and dots
 * - Convert 08xx -> 628xx, 0xx -> 62xx, preserve +62 / 62
 * - Only mobile numbers starting with 628 (length 10-15) are WhatsApp-eligible
 * - Resilient against address/text prefixes accidentally concatenated in Google Maps
 */
export function normalizeIndonesianPhone(rawInput: string | null | undefined): NormalizedPhone {
  if (!rawInput) {
    return { phoneRaw: null, phoneE164: null, phoneIsMobile: false };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { phoneRaw: null, phoneE164: null, phoneIsMobile: false };
  }

  // 1. Try mobile phone pattern first (Indonesian mobile: +628, 628, 08 followed by 1,2,3,5,7,8,9 and 7-12 digits)
  const mobileRegex = /(?:\+62|62|0)[\s\-]*(?:8[1-35-9][\d\s\-]{6,12}\d)/g;
  const mobileMatches = Array.from(trimmed.matchAll(mobileRegex));
  if (mobileMatches.length > 0) {
    for (let i = mobileMatches.length - 1; i >= 0; i--) {
      const matchText = mobileMatches[i][0];
      const digits = matchText.replace(/\D/g, '');
      let e164 = digits;
      if (e164.startsWith('0')) e164 = `62${e164.slice(1)}`;
      else if (e164.startsWith('8')) e164 = `62${e164}`;

      if (e164.startsWith('628') && e164.length >= 10 && e164.length <= 15) {
        return {
          phoneRaw: matchText.trim(),
          phoneE164: e164,
          phoneIsMobile: true
        };
      }
    }
  }

  // 2. Try landline pattern ((021), 0274, +6221, etc.)
  const landlineRegex = /(?:\+62|62|0|\(0)[\s\-()]*(?:2[1-9]|3[1-9]|7[1-9]|9[1-9])\d?[\s\-().\d]{5,10}\d/;
  const landlineMatch = trimmed.match(landlineRegex);
  if (landlineMatch) {
    const digits = landlineMatch[0].replace(/\D/g, '');
    let e164 = digits;
    if (e164.startsWith('0')) e164 = `62${e164.slice(1)}`;
    else if (!e164.startsWith('62')) e164 = `62${e164}`;

    if (e164.startsWith('62') && e164.length >= 8 && e164.length <= 15) {
      return {
        phoneRaw: landlineMatch[0].trim(),
        phoneE164: e164,
        phoneIsMobile: false
      };
    }
  }

  // 3. Fallback for clean digits input that might not match above regex
  let digits = trimmed.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(digits)) {
    digits = digits.replace(/\D/g, '');
  }

  if (!digits || digits.length < 7) {
    return { phoneRaw: trimmed, phoneE164: null, phoneIsMobile: false };
  }

  let e164 = digits;
  if (e164.startsWith('0')) {
    e164 = `62${e164.slice(1)}`;
  } else if (e164.startsWith('8')) {
    e164 = `62${e164}`;
  } else if (!e164.startsWith('62')) {
    return {
      phoneRaw: trimmed,
      phoneE164: e164,
      phoneIsMobile: false
    };
  }

  const isMobile = e164.startsWith('628') && e164.length >= 10 && e164.length <= 15;

  return {
    phoneRaw: trimmed,
    phoneE164: e164,
    phoneIsMobile: isMobile
  };
}
