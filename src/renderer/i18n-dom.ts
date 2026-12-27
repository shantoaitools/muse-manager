/**
 * Release-notes helper (English-only UI).
 *
 * Release notes may contain per-language sections; pick the English section
 * when present, otherwise return the raw text unchanged.
 */
export function pickLocalizedReleaseNotes(raw: string): string {
  const text = (raw || "").trim();
  if (!text) return "";
  const enMatch = text.match(/(?:^|\n)#{1,3}\s*English\s*\n([\s\S]*?)(?=\n#{1,3}\s|$)/i);
  if (enMatch?.[1]?.trim()) return enMatch[1].trim();
  return text;
}
