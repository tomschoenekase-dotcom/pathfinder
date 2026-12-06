// Plain data, no zod: the visitor chat bundle imports this directly.
export const SUPPORTED_CHAT_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'it', label: 'Italiano' },
  { code: 'pt', label: 'Português' },
  { code: 'zh', label: '中文' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'ar', label: 'العربية' },
] as const

export type SupportedChatLanguage = (typeof SUPPORTED_CHAT_LANGUAGES)[number]['label']

export const SUPPORTED_CHAT_LANGUAGE_LABELS = SUPPORTED_CHAT_LANGUAGES.map(
  (language) => language.label,
) as unknown as readonly [SupportedChatLanguage, ...SupportedChatLanguage[]]
