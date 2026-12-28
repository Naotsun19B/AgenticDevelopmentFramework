import { defineTranslations } from '@getpaseo/plugin/client';

import { EN_MESSAGES } from './locales/en';
import { JA_MESSAGES } from './locales/ja';

export const messages = defineTranslations({ resources: { en: EN_MESSAGES, ja: JA_MESSAGES } });
