import { defineSettings } from '@getpaseo/plugin';
import { z } from 'zod';

/** The output's height in lines, before it scrolls. */
export const DEFAULT_VISIBLE_LINES = 15;
export const VISIBLE_LINE_CHOICES = [5, 10, 15, 20, 25, 30, 40, 50] as const;

/** Display settings, kept per device: a phone and a desktop can show different heights. */
export const displaySettings = defineSettings({
  id: 'display',
  scope: 'device',
  version: 1,
  schema: z.object({
    showTerminalButtons: z.boolean().default(true),
    showRecommendations: z.boolean().default(true),
    visibleLines: z.number().int().min(1).max(200).default(DEFAULT_VISIBLE_LINES),
  }),
});
