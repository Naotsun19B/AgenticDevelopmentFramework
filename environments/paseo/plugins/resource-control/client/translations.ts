import { defineTranslations, type useTranslation } from '@getpaseo/plugin/client';

import { EN_MESSAGES } from './locales/en';
import { JA_MESSAGES } from './locales/ja';

export const messages = defineTranslations({ resources: { en: EN_MESSAGES, ja: JA_MESSAGES } });

/** Translator bound to the language of the client displaying the controls. */
export type Translate = ReturnType<typeof useTranslation<typeof EN_MESSAGES>>['t'];
