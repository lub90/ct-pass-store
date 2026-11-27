import { createI18n } from 'vue-i18n';
import v000 from '@/migrations/v0.0.0/i18n'; // migration v0.0.0 hook
import de, { type Messages } from './de';
import en from './en';
import type { Language } from './language';

/** The texts a migration folder brings: one top-level namespace of its own per language. */
export interface MigrationMessages {
    de: { migration: Record<string, unknown> };
    en: { migration: Record<string, unknown> };
}

/** The message files of the migration folders, merged next to the core's. */
const EXTRA_MESSAGES: readonly MigrationMessages[] = [
    v000, // migration v0.0.0 hook
];

/** The core messages with each extra's namespaces added; a namespace that exists already throws. */
export function mergeMessages(
    base: Readonly<Record<Language, Messages>>,
    extra: readonly { readonly [L in Language]: Record<string, unknown> }[],
): Record<Language, Messages> {
    const merge = (language: Language): Messages =>
        extra.reduce<Messages>((merged, m) => {
            for (const key of Object.keys(m[language])) {
                if (Object.hasOwn(merged, key)) throw new Error(`message namespace ${key} exists`);
            }
            return { ...merged, ...m[language] };
        }, base[language]);
    return { de: merge('de'), en: merge('en') };
}

export function createAppI18n(language: Language) {
    return createI18n<[Messages], Language, false>({
        legacy: false,
        locale: language,
        fallbackLocale: 'en',
        messages: mergeMessages({ de, en }, EXTRA_MESSAGES),
    });
}

export { SUPPORTED, pickLanguage, type Language } from './language';
export { pageTexts, type PageTextsInput } from './custom-texts';
