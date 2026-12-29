/**
 * Languages an administrator can add. Right-to-left languages are left out
 * because the screens have not been laid out for them. Each is shown by its
 * own name, so people can find theirs whatever language is on screen.
 */
const CODES = [
  "bg", "cs", "cy", "da", "de", "el", "en-US", "es", "et", "fi", "fr", "ga", "hr", "hu", "is",
  "it", "ja", "ko", "lt", "lv", "nb", "nl", "pl", "pt", "pt-BR", "ro", "sk", "sl", "sq", "sr",
  "sv", "tr", "uk", "vi", "zh-CN",
];

function ownName(code: string): string {
  const name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
}

export interface LanguageChoice {
  code: string;
  name: string;
}

export const LANGUAGE_CHOICES: LanguageChoice[] = CODES.map((code) => ({
  code,
  name: ownName(code),
})).sort((a, b) => a.name.localeCompare(b.name));
