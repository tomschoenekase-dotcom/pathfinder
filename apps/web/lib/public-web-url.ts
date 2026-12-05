/** The canonical public origin of the marketing site and visitor guides (same fallback as app/layout.tsx). */
export function publicWebUrl(): URL {
  return new URL(process.env.NEXT_PUBLIC_WEB_URL ?? 'https://torchiko.com')
}
