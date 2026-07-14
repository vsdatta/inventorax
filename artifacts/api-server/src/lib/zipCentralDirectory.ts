import zlib from "node:zlib";
import type { File } from "@google-cloud/storage";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_FIXED_SIZE = 30;
// Max ZIP comment length (64KB) + EOCD record (22 bytes) + slack.
const EOCD_SEARCH_WINDOW = 66_000;

export class CorruptZipError extends Error {}
export class UnsupportedZipFeatureError extends Error {}

export interface ZipCentralDirectoryEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  compressionMethod: number; // 0 = stored, 8 = deflate
  isEncrypted: boolean;
  isDirectory: boolean;
  // CRC-32 of the uncompressed entry, read straight from the central
  // directory metadata — cheap enough to compare across versions without
  // ever fetching an entry's actual content, which is what makes
  // Analyze-Changes-Only able to detect unchanged files without paying the
  // full-content read cost.
  crc32: number;
}

export interface ZipInventoryResult {
  entries: ZipCentralDirectoryEntry[];
  archiveSize: number;
}

/**
 * Reads only the ZIP End-of-Central-Directory record and the Central
 * Directory itself, via HTTP range requests against object storage — the
 * archive's compressed file data is never downloaded during inventory.
 * This is what makes inventorying safe for very large/many-entry archives:
 * cost scales with entry count (central directory size), not archive size.
 */
export async function readZipCentralDirectory(
  file: File,
): Promise<ZipInventoryResult> {
  const [metadata] = await file.getMetadata();
  const archiveSize = Number(metadata.size ?? 0);
  if (!archiveSize || archiveSize < 22) {
    throw new CorruptZipError(
      "Archive is too small to contain a valid ZIP structure",
    );
  }

  const tailStart = Math.max(0, archiveSize - EOCD_SEARCH_WINDOW);
  const [tail] = await file.download({ start: tailStart, end: archiveSize - 1 });

  const eocdIndex = findLastSignature(tail, EOCD_SIGNATURE);
  if (eocdIndex === -1) {
    throw new CorruptZipError(
      "End-of-Central-Directory record not found; archive is corrupt, not a ZIP, or truncated",
    );
  }
  const eocd = tail.subarray(eocdIndex);
  if (eocd.length < 22) {
    throw new CorruptZipError("End-of-Central-Directory record is truncated");
  }

  const totalEntries = eocd.readUInt16LE(10);
  const cdSize = eocd.readUInt32LE(12);
  const cdOffset = eocd.readUInt32LE(16);

  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new UnsupportedZipFeatureError(
      "This archive uses the ZIP64 extension (needed for very large or >65,535-entry archives), which streaming inventory does not yet support",
    );
  }
  if (cdOffset + cdSize > archiveSize) {
    throw new CorruptZipError(
      "Central directory offset/size is inconsistent with the archive's actual length",
    );
  }

  const entries: ZipCentralDirectoryEntry[] = [];
  if (cdSize > 0) {
    const [cdBuffer] = await file.download({
      start: cdOffset,
      end: cdOffset + cdSize - 1,
    });
    let offset = 0;
    while (offset + 46 <= cdBuffer.length) {
      const sig = cdBuffer.readUInt32LE(offset);
      if (sig !== CD_SIGNATURE) break;
      const generalPurposeFlag = cdBuffer.readUInt16LE(offset + 8);
      const compressionMethod = cdBuffer.readUInt16LE(offset + 10);
      const crc32 = cdBuffer.readUInt32LE(offset + 16);
      const compressedSize = cdBuffer.readUInt32LE(offset + 20);
      const uncompressedSize = cdBuffer.readUInt32LE(offset + 24);
      const nameLen = cdBuffer.readUInt16LE(offset + 28);
      const extraLen = cdBuffer.readUInt16LE(offset + 30);
      const commentLen = cdBuffer.readUInt16LE(offset + 32);
      const externalAttrs = cdBuffer.readUInt32LE(offset + 38);
      const localHeaderOffset = cdBuffer.readUInt32LE(offset + 42);
      const nameStart = offset + 46;
      const name = cdBuffer.toString("utf-8", nameStart, nameStart + nameLen);

      const unixMode = externalAttrs >>> 16;
      entries.push({
        name,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        compressionMethod,
        crc32,
        isEncrypted: (generalPurposeFlag & 0x1) !== 0,
        isDirectory: name.endsWith("/") || (unixMode !== 0 && (unixMode & 0o170000) === 0o040000),
      });

      offset = nameStart + nameLen + extraLen + commentLen;
    }
  }

  return { entries, archiveSize };
}

function findLastSignature(buf: Buffer, signature: number): number {
  for (let i = buf.length - 4; i >= 0; i--) {
    if (buf.readUInt32LE(i) === signature) return i;
  }
  return -1;
}

/**
 * Downloads and decompresses a single entry's data via a targeted range
 * request, without touching the rest of the archive. Two small reads: the
 * fixed-size local file header (to learn the exact data offset), then the
 * entry's compressed data.
 */
export async function extractZipEntryData(
  file: File,
  entry: ZipCentralDirectoryEntry,
): Promise<Buffer> {
  if (entry.isEncrypted) {
    throw new UnsupportedZipFeatureError(
      `Entry "${entry.name}" is encrypted; encrypted archive entries are not supported`,
    );
  }
  if (entry.compressedSize === 0) return Buffer.alloc(0);

  const [header] = await file.download({
    start: entry.localHeaderOffset,
    end: entry.localHeaderOffset + LOCAL_HEADER_FIXED_SIZE - 1,
  });
  if (header.length < LOCAL_HEADER_FIXED_SIZE || header.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) {
    throw new CorruptZipError(`Local file header signature mismatch for "${entry.name}"`);
  }
  const nameLen = header.readUInt16LE(26);
  const extraLen = header.readUInt16LE(28);
  const dataStart = entry.localHeaderOffset + LOCAL_HEADER_FIXED_SIZE + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize - 1;

  const [compressed] = await file.download({ start: dataStart, end: dataEnd });

  if (entry.compressionMethod === 0) return compressed;
  if (entry.compressionMethod === 8) return zlib.inflateRawSync(compressed);
  throw new UnsupportedZipFeatureError(
    `Entry "${entry.name}" uses unsupported compression method ${entry.compressionMethod}`,
  );
}
