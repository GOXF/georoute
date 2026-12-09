/**
 * Pure SpeechSynthesis voice filtering helper.
 * Kept DOM-free so unit tests and injected scripts share one exact implementation.
 */

function primaryLang(tag: string): string {
  const normalized = tag.trim().toLowerCase().replace(/_/g, "-");
  const dash = normalized.indexOf("-");
  return dash === -1 ? normalized : normalized.slice(0, dash);
}

/**
 * Filter a native `SpeechSynthesisVoice[]` array to match `targetTag`.
 * Prefers exact tag matches (e.g. `en-US`), falls back to primary language
 * matches (e.g. `en-*`), and returns `[]` if the OS has no matching voices
 * rather than leaking a conflicting OS language (such as `zh-CN`).
 */
export function filterVoicesForLocale<T extends { lang: string }>(
  voices: readonly T[],
  targetTag: string
): T[] {
  if (voices.length === 0) return [];
  const normalizedTarget = targetTag.trim().toLowerCase().replace(/_/g, "-");
  const targetPrimary = primaryLang(normalizedTarget);

  const exact: T[] = [];
  const samePrimary: T[] = [];

  for (const voice of voices) {
    const lang =
      typeof voice?.lang === "string"
        ? voice.lang.trim().toLowerCase().replace(/_/g, "-")
        : "";
    if (!lang) continue;
    if (lang === normalizedTarget) {
      exact.push(voice);
    } else if (primaryLang(lang) === targetPrimary) {
      samePrimary.push(voice);
    }
  }

  return exact.length > 0 ? exact : samePrimary;
}
