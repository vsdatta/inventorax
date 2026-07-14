/**
 * Env-configurable ingestion safety limits. Replaces the previous hard
 * MAX_FILE_COUNT rejection — file *count* alone is never a rejection
 * reason. Archives are only rejected for real capacity/security reasons:
 * exceeding total expanded bytes, using an unsupported ZIP feature
 * (ZIP64/encryption), or being structurally corrupt.
 */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const ingestionConfig = {
  /** Entries processed per checkpointed batch during extraction. */
  batchSize: envInt("INGEST_BATCH_SIZE", 200),
  /** Total decompressed bytes an archive may expand to before rejection. */
  maxExpandedBytes: envInt("INGEST_MAX_EXPANDED_BYTES", 500 * 1024 * 1024),
  /** Per-file compression ratio above which a file is flagged (not rejected) as a possible bomb. */
  maxCompressionRatio: envInt("INGEST_MAX_COMPRESSION_RATIO", 100),
  /** Per-file size above which contents are skipped (metadata still recorded). */
  maxSingleFileBytes: envInt("INGEST_MAX_SINGLE_FILE_BYTES", 50 * 1024 * 1024),
  /** Soft cap on how many text samples are collected for AI analysis, regardless of archive size. */
  maxTextSamples: envInt("INGEST_MAX_TEXT_SAMPLES", 40),
  /** Per-batch cap on how many files get their text sampled/parsed. */
  parseableFilesPerBatch: envInt("INGEST_PARSEABLE_FILES_PER_BATCH", 40),
};

export const EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".sh",
  ".bat",
  ".cmd",
  ".msi",
  ".app",
]);

export const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".md",
  ".txt",
  ".py",
  ".go",
  ".rb",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".css",
  ".html",
  ".yaml",
  ".yml",
  ".sql",
  ".toml",
]);

export interface ExcludeCategory {
  id: string;
  /** Human-readable label shown in the excluded-file summary. */
  label: string;
  pattern: RegExp;
}

// Non-source noise that is excluded from the inventory entirely by default
// — never counted toward fileCount, never analyzed. A founder can opt a
// specific audit run out of this default via Project.includeExcludedPaths
// (e.g. to deliberately audit a vendored dependency).
export const DEFAULT_EXCLUDE_CATEGORIES: ExcludeCategory[] = [
  { id: "node_modules", label: "Dependencies (node_modules)", pattern: /(^|\/)node_modules\// },
  { id: "vendor", label: "Vendored dependencies (vendor)", pattern: /(^|\/)vendor\// },
  { id: "build_output", label: "Build output (dist/build)", pattern: /(^|\/)(dist|build)\// },
  { id: "coverage", label: "Coverage reports", pattern: /(^|\/)coverage\// },
  { id: "cache", label: "Cache directories", pattern: /(^|\/)(\.cache|\.next|__pycache__)\// },
  { id: "vcs", label: "Version-control internals (.git)", pattern: /(^|\/)\.git\// },
  {
    id: "lockfiles",
    label: "Lockfiles",
    pattern: /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Gemfile\.lock|poetry\.lock|composer\.lock)$/,
  },
];

/** Returns the default-exclude category a path matches, if any. */
export function matchDefaultExcludeCategory(entryPath: string): ExcludeCategory | undefined {
  return DEFAULT_EXCLUDE_CATEGORIES.find((c) => c.pattern.test(entryPath));
}

const HIGH_PRIORITY_NAME_PATTERNS = [
  /readme/i,
  /architecture/i,
  /package\.json$/i,
  /schema/i,
  /route/i,
  /service/i,
  /middleware/i,
  /polic(y|ies)/i,
  /security/i,
  /governance/i,
  /invention/i,
  /patent/i,
  /research/i,
  /design/i,
];

export type EntryClassification = "skip" | "high" | "normal" | "low";

/** Classifies an archive entry from its path alone (no content needed). */
export function classifyEntryPath(entryPath: string): EntryClassification {
  const lower = entryPath.toLowerCase();
  const dotIndex = lower.lastIndexOf(".");
  const ext = dotIndex === -1 ? "" : lower.slice(dotIndex);
  if (!TEXT_EXTENSIONS.has(ext) && !EXECUTABLE_EXTENSIONS.has(ext)) return "low";
  if (HIGH_PRIORITY_NAME_PATTERNS.some((p) => p.test(lower))) return "high";
  if (TEXT_EXTENSIONS.has(ext)) return "normal";
  return "low";
}
