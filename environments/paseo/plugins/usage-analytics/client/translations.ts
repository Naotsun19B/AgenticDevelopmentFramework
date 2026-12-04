import { defineTranslations, type useTranslation } from '@getpaseo/plugin/client';

import { EN_MESSAGES } from './locales/en';
import { JA_MESSAGES } from './locales/ja';

/** Screen messages with English fallback for other Paseo languages. */
export const messages = defineTranslations({ resources: { en: EN_MESSAGES, ja: JA_MESSAGES } });

/** The translation function for Usage Analytics messages. */
export type Translate = ReturnType<typeof useTranslation<typeof EN_MESSAGES>>['t'];
