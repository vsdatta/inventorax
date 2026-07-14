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

// Directories that are never worth downloading/sampling — build artifacts,
// dependency trees, VCS internals. Entries here are still counted in the
// inventory (from central-directory metadata alone) but their content is
// never fetched.
const SKIP_DIR_PATTERNS = [
  /(^|\/)node_modules\//,
  /(^|\/)vendor\//,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)coverage\//,
  /(^|\/)\.cache\//,
  /(^|\/)\.git\//,
  /(^|\/)\.next\//,
  /(^|\/)__pycache__\//,
];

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
  if (SKIP_DIR_PATTERNS.some((p) => p.test(entryPath))) return "skip";
  const lower = entryPath.toLowerCase();
  const dotIndex = lower.lastIndexOf(".");
  const ext = dotIndex === -1 ? "" : lower.slice(dotIndex);
  if (!TEXT_EXTENSIONS.has(ext) && !EXECUTABLE_EXTENSIONS.has(ext)) return "low";
  if (HIGH_PRIORITY_NAME_PATTERNS.some((p) => p.test(lower))) return "high";
  if (TEXT_EXTENSIONS.has(ext)) return "normal";
  return "low";
}
