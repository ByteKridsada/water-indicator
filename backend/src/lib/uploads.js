import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { AppError } from './errors.js';
import { detectImageType } from '../middleware/upload.js';

// Every stored path must stay inside UPLOAD_DIR, whatever ends up in the database.
export function resolveUpload(relative) {
  const abs = path.resolve(config.uploadDir, relative);
  if (abs !== config.uploadDir && !abs.startsWith(config.uploadDir + path.sep)) {
    throw new AppError(400, 'BAD_PATH', 'เส้นทางไฟล์ไม่ถูกต้อง');
  }
  return abs;
}

// Day folder name such as 2026-12-07, using Thai time so a photo sent after midnight in
// Thailand lands in the new day even when the server clock is UTC.
export function dayFolder(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok' }).format(date);
}

// Validates the upload by magic bytes and writes it under <folder>/<ownerId>/[<subfolder>/]<uuid>.<ext>.
// The client-supplied filename is never used (prevents path traversal).
export async function storeImage(file, folder, ownerId, subfolder = '') {
  if (!file) throw new AppError(400, 'NO_FILE', 'ต้องแนบไฟล์ในฟิลด์ image');
  const kind = detectImageType(file.buffer);
  const relative = path.join(folder, ownerId, subfolder, `${randomUUID()}.${kind.ext}`);
  const absolute = resolveUpload(relative);
  try {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, file.buffer);
  } catch (err) {
    // removeEmptyFolders can drop the day folder between mkdir and write; recreate it once
    if (err.code !== 'ENOENT') throw err;
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, file.buffer);
  }
  return { relative, kind, bytes: file.buffer.length };
}

export async function removeUpload(relative) {
  if (relative) await fs.rm(resolveUpload(relative), { force: true });
}

// After a file is deleted, drop its day folder and then its owner folder when they are empty.
// The top folder (e.g. line-images) is never removed. rmdir refuses a folder that still has files.
export async function removeEmptyFolders(relative) {
  if (!relative) return;
  const parts = path.dirname(relative).split(path.sep);
  // <folder>/<ownerId>/<day>: climb at most two levels, never the top folder itself
  for (let depth = parts.length; depth > 1 && depth > parts.length - 2; depth--) {
    try {
      await fs.rmdir(resolveUpload(parts.slice(0, depth).join(path.sep)));
    } catch {
      return; // not empty, already gone, or not removable: leave it
    }
  }
}
