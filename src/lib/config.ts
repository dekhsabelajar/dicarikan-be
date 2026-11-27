import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const configDir = path.resolve(__dirname, '../../config');

function readJsonConfig<T>(filename: string): T {
  const filePath = path.join(configDir, filename);
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

export interface AnalyticsConfig {
  whitespace: {
    weights: {
      demand: number;
      supply: number;
      digitalGap: number;
    };
    thresholds: {
      highOpportunity: number;
      potential: number;
    };
    minBusinessesForReliable: number;
  };
  businessScale: {
    minEntitiesSameDomain: number;
    minEntitiesSameBrand: number;
    brandNameSimilarityThreshold: number;
  };
  deduplication: {
    fallbackNameSimilarityThreshold: number;
    fallbackMaxDistanceMeters: number;
  };
}

export interface DefaultTemplatesConfig {
  intro: string;
  reminder_1: string;
  reminder_2: string;
}

export const genericDomains: string[] = readJsonConfig<string[]>('generic_domains.json').map((d) =>
  d.toLowerCase().trim()
);

export const defaultTemplates: DefaultTemplatesConfig = readJsonConfig<DefaultTemplatesConfig>(
  'default_templates.json'
);

export const analyticsConfig: AnalyticsConfig = readJsonConfig<AnalyticsConfig>('analytics.json');
