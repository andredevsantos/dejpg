import { readdir, unlink, rename, mkdir, stat, open, readFile } from "node:fs/promises";
import { resolve, extname, basename, join, dirname } from "node:path";
import ExifReader from "exifreader";

// How much of the file to read for EXIF. 256KB covers JPGs and TIFF-based RAWs.
const EXIF_READ_BYTES = 256 * 1024;
// JPEG magic bytes
const JPEG_SOI = 0xffd8;
// TIFF magic (little-endian "II" or big-endian "MM")
const TIFF_LE = 0x4949;
const TIFF_BE = 0x4d4d;

const RAW_EXTENSIONS = new Set([
  ".arw", ".cr2", ".cr3", ".dng", ".nef", ".nrw",
  ".orf", ".pef", ".raf", ".rw2", ".srw", ".3fr",
  ".iiq", ".x3f",
]);

const JPG_EXTENSIONS = new Set([".jpg", ".jpeg"]);

export interface FileEntry {
  path: string;
  ext: string;
}

export interface ScanResult {
  jpgCount: number;
  rawCount: number;
  matchedJpgs: string[];
}

export async function validateDirectory(path: string): Promise<string> {
  const resolved = resolve(path);
  const s = await stat(resolved);
  if (!s.isDirectory()) {
    throw new Error(`Not a directory: ${resolved}`);
  }
  return resolved;
}

export async function scanFiles(dir: string, recursive: boolean): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];
  const dirents = await readdir(dir, { withFileTypes: true });

  for (const d of dirents) {
    const fullPath = join(dir, d.name);
    if (d.isDirectory() && recursive) {
      entries.push(...(await scanFiles(fullPath, recursive)));
    } else if (d.isFile()) {
      const ext = extname(d.name).toLowerCase();
      if (JPG_EXTENSIONS.has(ext) || RAW_EXTENSIONS.has(ext)) {
        entries.push({ path: fullPath, ext });
      }
    }
  }
  return entries;
}

function sameDirKey(filePath: string): string {
  const dir = dirname(filePath);
  const base = basename(filePath, extname(filePath)).toLowerCase();
  return `${dir.toLowerCase()}|${base}`;
}

function baseNameKey(filePath: string): string {
  return basename(filePath, extname(filePath)).toLowerCase();
}

function extractDate(tags: Record<string, any>): string | null {
  const dt =
    tags["DateTimeOriginal"] ??
    tags["DateTimeDigitized"] ??
    tags["DateTime"];
  if (dt && dt.description) return dt.description;
  return null;
}

/**
 * Find the offset of an embedded JPEG or TIFF segment inside a buffer.
 * Many RAW formats (RAF, CR3, etc.) wrap a standard JPEG/TIFF with EXIF
 * inside a proprietary container. We scan for the magic bytes.
 */
function findEmbeddedOffset(buf: Buffer): number {
  // Start at byte 0 — covers JPG/TIFF files directly
  const first = buf.readUInt16BE(0);
  if (first === JPEG_SOI || first === TIFF_LE || first === TIFF_BE) return 0;

  // Scan for the first embedded JPEG (0xFFD8) or TIFF (0x4949 / 0x4D4D)
  for (let i = 2; i < buf.length - 1; i++) {
    const word = buf.readUInt16BE(i);
    if (word === JPEG_SOI || word === TIFF_LE || word === TIFF_BE) return i;
  }
  return -1;
}

async function readDateTaken(filePath: string): Promise<string | null> {
  try {
    const fh = await open(filePath, "r");
    const buf = Buffer.alloc(EXIF_READ_BYTES);
    const { bytesRead } = await fh.read(buf, 0, EXIF_READ_BYTES, 0);
    await fh.close();

    const data = buf.subarray(0, bytesRead);

    // Try parsing the raw buffer first (works for JPG, TIFF-based RAWs)
    try {
      const tags = ExifReader.load(data, { expanded: false });
      const date = extractDate(tags);
      if (date) return date;
    } catch {
      // Didn't work — try finding an embedded JPEG/TIFF
    }

    // Scan for embedded JPEG/TIFF (covers RAF, CR3, etc.)
    const offset = findEmbeddedOffset(data);
    if (offset > 0) {
      try {
        const tags = ExifReader.load(data.subarray(offset), { expanded: false });
        const date = extractDate(tags);
        if (date) return date;
      } catch {
        // embedded segment also failed
      }
    }

    return null;
  } catch {
    return null;
  }
}

export function findSameDirPairings(files: FileEntry[]): ScanResult {
  const map = new Map<string, FileEntry[]>();

  for (const f of files) {
    const key = sameDirKey(f.path);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(f);
  }

  let jpgCount = 0;
  let rawCount = 0;
  const matchedJpgs: string[] = [];

  for (const entries of map.values()) {
    const jpgs = entries.filter((e) => JPG_EXTENSIONS.has(e.ext));
    const raws = entries.filter((e) => RAW_EXTENSIONS.has(e.ext));

    jpgCount += jpgs.length;
    rawCount += raws.length;

    if (raws.length > 0) {
      for (const j of jpgs) {
        matchedJpgs.push(j.path);
      }
    }
  }

  return { jpgCount, rawCount, matchedJpgs };
}

export interface CrossFolderCallbacks {
  onProgress?: (checked: number, total: number) => void;
}

export async function findCrossFolderPairings(
  files: FileEntry[],
  callbacks?: CrossFolderCallbacks
): Promise<ScanResult> {
  // Group by baseName only (ignoring directory)
  const map = new Map<string, FileEntry[]>();

  for (const f of files) {
    const key = baseNameKey(f.path);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(f);
  }

  let jpgCount = 0;
  let rawCount = 0;
  const matchedJpgs: string[] = [];

  // Pre-cache: read EXIF dates for all files that might need cross-folder checks.
  // This avoids re-reading the same RAW file for every JPG candidate.
  const dateCache = new Map<string, string | null>();
  const filesToCache: string[] = [];

  for (const entries of map.values()) {
    const jpgs = entries.filter((e) => JPG_EXTENSIONS.has(e.ext));
    const raws = entries.filter((e) => RAW_EXTENSIONS.has(e.ext));
    if (raws.length === 0) continue;

    const hasCrossDir = jpgs.some(
      (j) => !raws.some((r) => dirname(j.path).toLowerCase() === dirname(r.path).toLowerCase())
    );
    if (hasCrossDir) {
      for (const e of [...jpgs, ...raws]) filesToCache.push(e.path);
    }
  }

  // Read dates in parallel batches
  const BATCH = 20;
  for (let i = 0; i < filesToCache.length; i += BATCH) {
    const batch = filesToCache.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((p) => readDateTaken(p)));
    for (let k = 0; k < batch.length; k++) {
      dateCache.set(batch[k], results[k]);
    }
    callbacks?.onProgress?.(Math.min(i + BATCH, filesToCache.length), filesToCache.length);
  }

  for (const entries of map.values()) {
    const jpgs = entries.filter((e) => JPG_EXTENSIONS.has(e.ext));
    const raws = entries.filter((e) => RAW_EXTENSIONS.has(e.ext));

    jpgCount += jpgs.length;
    rawCount += raws.length;

    if (raws.length === 0) continue;

    for (const j of jpgs) {
      const inSameDir = raws.some(
        (r) => dirname(j.path).toLowerCase() === dirname(r.path).toLowerCase()
      );

      if (inSameDir) {
        matchedJpgs.push(j.path);
      } else {
        const jpgDate = dateCache.get(j.path) ?? null;
        if (jpgDate === null) continue;

        for (const r of raws) {
          const rawDate = dateCache.get(r.path) ?? null;
          if (rawDate !== null && jpgDate === rawDate) {
            matchedJpgs.push(j.path);
            break;
          }
        }
      }
    }
  }

  return { jpgCount, rawCount, matchedJpgs };
}

export async function createBackupDir(targetDir: string): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(targetDir, `_jpg_backup_${timestamp}`);
  await mkdir(backupDir, { recursive: true });
  return backupDir;
}

export async function deleteFile(filePath: string): Promise<void> {
  await unlink(filePath);
}

export async function backupFile(filePath: string, backupDir: string): Promise<void> {
  const dest = join(backupDir, basename(filePath));
  await rename(filePath, dest);
}
