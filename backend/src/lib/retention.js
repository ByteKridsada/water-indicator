import { query } from '../db.js';
import { removeEmptyFolders, removeUpload } from './uploads.js';

// Original photos are kept for 24 hours after a successful interpretation, then the file is
// deleted. The row and its ai_image_results stay. Only 'processed' images are ever deleted, so a
// photo that is still queued or failed can be retried.
export const RETENTION_INTERVAL_MS = 60 * 60 * 1000;
const BATCH_SIZE = 100;

let timer = null;
let running = false;

// Deletes one batch of expired files and returns how many images were marked deleted.
export async function deleteExpiredImages() {
  const due = await query(
    `SELECT id, file_path FROM images
      WHERE status = 'processed' AND expires_at < now()
      ORDER BY expires_at
      LIMIT $1`,
    [BATCH_SIZE]
  );
  let deleted = 0;
  for (const row of due.rows) {
    try {
      // rm with force: a file that is already gone counts as deleted
      await removeUpload(row.file_path);
      await removeEmptyFolders(row.file_path);
      // the status guard keeps a concurrent change (e.g. a manual edit) from being overwritten
      await query(
        `UPDATE images SET status = 'deleted', file_path = NULL, deleted_at = now()
          WHERE id = $1 AND status = 'processed'`,
        [row.id]
      );
      deleted++;
    } catch (err) {
      // Skip it; the next run tries again
      console.error(`Retention: could not delete image ${row.id}:`, err.message);
    }
  }
  return deleted;
}

async function runOnce() {
  if (running) return;
  running = true;
  try {
    // keep going while full batches come back, so a backlog clears in one run
    let n;
    do {
      n = await deleteExpiredImages();
      if (n > 0) console.log(`Retention: deleted ${n} expired photo file(s)`);
    } while (n === BATCH_SIZE);
  } catch (err) {
    console.error('Retention run failed:', err.message);
  } finally {
    running = false;
  }
}

// Runs once now (catches files that expired while the API was down), then every hour.
// ≈ Timer.scheduledTimer: setInterval lives and dies with this process.
export function startRetentionJob() {
  if (timer) return;
  runOnce();
  timer = setInterval(runOnce, RETENTION_INTERVAL_MS);
  timer.unref(); // don't keep the process alive just for this timer
  console.log('Photo retention job started (every hour)');
}

// Tests only
export function stopRetentionJob() {
  clearInterval(timer);
  timer = null;
}
