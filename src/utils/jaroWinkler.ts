/**
 * Compute Jaro-Winkler similarity between two strings in range [0, 1].
 */
export function jaroWinkler(s1: string, s2: string): number {
  const a = s1.trim();
  const b = s2.trim();

  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  const matchDistance = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatches = new Array<boolean>(a.length).fill(false);
  const bMatches = new Array<boolean>(b.length).fill(false);

  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, b.length);
    for (let j = start; j < end; j++) {
      if (bMatches[j] || a[i] !== b[j]) continue;
      aMatches[i] = true;
      bMatches[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatches[i]) continue;
    while (!bMatches[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, a.length, b.length);
  for (let i = 0; i < maxPrefix; i++) {
    if (a[i] === b[i]) {
      prefix++;
    } else {
      break;
    }
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}

const GENERIC_BRANCH_WORDS = new Set(['cabang', 'branch', 'outlet', 'pusat', 'cab']);

/**
 * Normalize business name per PRD 3.3C:
 * lowercase, remove punctuation, remove generic branch/location words and trailing numbers, collapse spaces.
 */
export function normalizeBusinessName(
  name: string,
  locationHints: string[] = []
): string {
  const hintTokens = new Set(
    locationHints
      .flatMap((h) => h.toLowerCase().split(/[\s,.-]+/))
      .map((t) => t.trim())
      .filter((t) => t.length >= 3)
  );

  const cleaned = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokens = cleaned.split(' ').filter((token) => {
    if (!token) return false;
    if (GENERIC_BRANCH_WORDS.has(token)) return false;
    if (hintTokens.has(token)) return false;
    return true;
  });

  // Remove trailing numeric tokens (e.g. "Kopi Kenangan 2")
  while (tokens.length > 1 && /^\d+$/.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  return tokens.join(' ').trim();
}
