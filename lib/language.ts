const LANGUAGE_ALIASES: Record<string, string> = {
  javascript: "javascript",
  js: "javascript",
  node: "javascript",
  nodejs: "javascript",
  typescript: "typescript",
  ts: "typescript",
  python: "python3",
  python3: "python3",
  py: "python3",
  java: "java",
  c: "c",
  "c++": "cpp",
  cpp: "cpp",
  "c#": "csharp",
  csharp: "csharp",
  cs: "csharp",
  php: "php",
  ruby: "ruby",
  rb: "ruby",
  go: "go",
  golang: "go",
  rust: "rust",
  kotlin: "kotlin",
  swift: "swift",
  sql: "sql",
  sqlite: "sql",
  sqlite3: "sql",
  postgres: "sql",
  postgresql: "sql",
};

/**
 * Resolves a language name, alias or database id into a runner language.
 * Chapters in the platform sometimes store the language name directly in
 * `programmingLanguageId` and sometimes store a real relation id, so any
 * cuid/uuid that reaches the client is mapped to a safe default.
 */
export function normalizeLanguage(raw?: string | null): string {
  const value = (raw || "").toLowerCase().trim();

  if (!value) {
    return "javascript";
  }

  const looksLikeUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const looksLikeCuid = /^c[a-z0-9]{20,}$/i.test(value);

  if (looksLikeUuid || looksLikeCuid) {
    return "javascript";
  }

  return LANGUAGE_ALIASES[value] || "javascript";
}

/** Language id understood by the Monaco editor. */
export function monacoLanguage(raw?: string | null): string {
  const language = normalizeLanguage(raw);

  if (language === "python3") return "python";
  if (language === "sql") return "sql";

  return language;
}
