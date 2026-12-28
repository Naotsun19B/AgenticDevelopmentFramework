import type { EN_MESSAGES } from './en';

/** The English keys plus the plural forms a language uses; a key left out shows in English. */
type PluralForms = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

type Messages<Resource> = {
  readonly [Key in keyof Resource]?: Resource[Key] extends string ? string : Messages<Resource[Key]>;
};

export type Translation = Messages<typeof EN_MESSAGES> & {
  readonly settings?: { readonly [Key in `lines_${PluralForms}`]?: string };
};
