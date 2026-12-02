import { z } from 'zod';
import { cleanBrandAssets, cleanBrandColours, isOwnBrandAssetPath } from '@/lib/brand/assets';
import { Q_INDUSTRY, Q_GOAL } from './onboardingData';
import type { SetupDraft } from './setup';
const text = (max: number) => z.string().max(max);
const list = (n: number, max: number) => z.array(text(max)).max(n);
const schema = z.object({
  step: z.number().int().min(0).max(2), updatedAt: z.number().int().nonnegative(), displayName: text(160),
  site: text(500), description: text(4000), name: text(160), industry: text(120), offerings: list(20, 200),
  audience: list(10, 80), goal: text(120), tone: list(10, 40), brief: text(6000), channels: list(10, 40),
  cadence: z.enum(['weekly', '3x_week', 'daily']), weekNote: text(800), assets: z.array(z.unknown()).max(16),
  colours: z.unknown(), unconfirmedFacts: list(20, 200),
}).strict();
export function parseSetupDraft(raw: unknown, ownerId: string): SetupDraft | null {
  const value = schema.safeParse(raw);
  if (!value.success) return null;
  const assets = cleanBrandAssets(value.data.assets);
  if (!assets || assets.some(asset => !isOwnBrandAssetPath(ownerId, asset.path, asset.kind))) return null;
  if (value.data.industry && !Q_INDUSTRY.some(([, label]) => label === value.data.industry)) return null;
  if (value.data.goal && !Q_GOAL.some(([, label]) => label === value.data.goal)) return null;
  if (value.data.channels.some(channel => !['Instagram', 'TikTok', 'LinkedIn', 'YouTube', 'Email'].includes(channel))) return null;
  return {...value.data, assets, colours: cleanBrandColours(value.data.colours)};
}
