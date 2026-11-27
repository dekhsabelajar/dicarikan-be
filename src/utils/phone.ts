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
 */
export function normalizeIndonesianPhone(rawInput: string | null | undefined): NormalizedPhone {
  if (!rawInput) {
    return { phoneRaw: null, phoneE164: null, phoneIsMobile: false };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { phoneRaw: null, phoneE164: null, phoneIsMobile: false };
  }

  let digits = trimmed.replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(digits)) {
    // Strip any remaining non-digit characters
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
    // Non-Indonesian or unrecognized prefix; keep digits as-is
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
