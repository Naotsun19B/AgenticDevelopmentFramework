// The settings screen's UI text, in the language the Paseo app is set to. English is the
// fallback: a language Paseo shows that has no messages here, or a key one leaves
// out, shows in English.

import { defineTranslations, type useTranslation } from '@getpaseo/plugin/client';

import { EN_MESSAGES } from './locales/en';
import { JA_MESSAGES } from './locales/ja';

/** A translation of the English messages: the same keys, any of them left out. */
export type Translation<TResource> = {
  readonly [Key in keyof TResource]?: (TResource[Key] extends string ? string : Translation<TResource[Key]>);
};

/** The panel's messages in every language it has. */
export const messages = defineTranslations({ resources: { en: EN_MESSAGES, ja: JA_MESSAGES } });

/** Looks up one message in the app's language, as `useTranslation(messages)` returns it. */
export type Translate = ReturnType<typeof useTranslation<typeof EN_MESSAGES>>['t'];
