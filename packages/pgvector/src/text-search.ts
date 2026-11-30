/**
 * The text search configuration Postgres ships for each language, by its ISO 639-1 code.
 */
const TEXT_SEARCH_CONFIGS: Record<string, string> = {
    ar: 'arabic',
    ca: 'catalan',
    da: 'danish',
    de: 'german',
    el: 'greek',
    en: 'english',
    es: 'spanish',
    et: 'estonian',
    eu: 'basque',
    fi: 'finnish',
    fr: 'french',
    ga: 'irish',
    hi: 'hindi',
    hu: 'hungarian',
    hy: 'armenian',
    id: 'indonesian',
    it: 'italian',
    lt: 'lithuanian',
    nb: 'norwegian',
    ne: 'nepali',
    nl: 'dutch',
    nn: 'norwegian',
    no: 'norwegian',
    pt: 'portuguese',
    ro: 'romanian',
    ru: 'russian',
    sr: 'serbian',
    sv: 'swedish',
    ta: 'tamil',
    tr: 'turkish',
    yi: 'yiddish',
};

const CONFIG_NAME = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

/**
 * The text search configuration a locale is searched with. A locale Postgres has no configuration for uses `simple`,
 * which matches whole words.
 */
export const textSearchConfigOf = (locale: string | undefined, overrides: Readonly<Record<string, string>> | undefined): string => {
    const configured =
        (locale === undefined ? undefined : (overrides?.[locale] ?? TEXT_SEARCH_CONFIGS[locale.toLowerCase().split(/[-_]/)[0]!])) ??
        'simple';
    if (!CONFIG_NAME.test(configured)) {
        throw new Error(
            `'${configured}' is not a text search configuration name. Use a name like 'norwegian' or 'public.norwegian_unaccent'.`
        );
    }
    return configured;
};
