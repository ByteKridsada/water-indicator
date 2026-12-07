import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteLineImage,
  fetchLocationPhotoUrl,
  listLocationImages,
  retryImageInterpretation,
  uploadInterpretationImage,
} from '../api/locations.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime, timeAgo } from '../lib/format.js';
import { SOURCE_TEXT, failureShort } from '../lib/aiLabels.js';
import { AiResultDialog } from './AiResultDialog.jsx';
import { IconChevronLeft, IconChevronRight, IconUpload } from './icons.jsx';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// rows per page: the table stays short however many photos pile up
const PAGE_SIZE = 8;
// how often the page refreshes while AI is still working
const POLL_MS = 4000;

const isPending = (status) => status === 'received' || status === 'processing';

// Pick the pill from images.status first: after a retry the image is "received" while its
// latest ai_result is still the old failed one. ai_result only decides once it is processed.
function statusPill(status, aiResult, aiEnabled) {
  // with AI switched off nothing will ever process the photo, so don't promise a result
  if (isPending(status) && !aiEnabled) return null;
  if (isPending(status)) return { text: 'รอแปลผล', className: 'pill--neutral' };
  if (status === 'failed') return { text: 'แปลผลไม่สำเร็จ', className: 'pill--neutral' };
  // a deleted photo keeps its results, so it is summarised the same way as a processed one
  if ((status === 'processed' || status === 'deleted') && aiResult) {
    if (aiResult.status === 'success') return { text: 'แปลผลแล้ว', className: 'pill--teal' };
    if (aiResult.status === 'low_confidence') {
      return { text: 'แปลผลแล้ว · ความมั่นใจต่ำ', className: 'pill--indigo' };
    }
  }
  if (status === 'deleted') return { text: 'ลบรูปแล้ว', className: 'pill--neutral' };
  return null;
}

// One table row. The thumbnail loads its own blob and revokes the object URL on unmount,
// like a SwiftUI view owning an image loader that is released when the view goes away.
function PhotoRow({ image, aiEnabled, onRetried, onDeleted }) {
  const { user } = useAuth();
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  // status comes from the parent list, which polls while any image is waiting for AI
  const status = image.status;
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    // a deleted photo has no file to load
    if (!image.file_url) return undefined;
    let cancelled = false;
    let objectUrl = null;
    fetchLocationPhotoUrl(image.file_url)
      .then((url) => {
        if (cancelled) URL.revokeObjectURL(url);
        else {
          objectUrl = url;
          setSrc(url);
        }
      })
      .catch(() => !cancelled && setFailed(true));
    // cleanup runs on unmount or when the image changes ≈ deinit / onDisappear
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image.file_url]);

  const uploader = image.uploaded_by
    ? [image.uploaded_by.first_name, image.uploaded_by.last_name].filter(Boolean).join(' ')
    : '';

  async function handleRetry() {
    setRetrying(true);
    setRetryError('');
    try {
      await retryImageInterpretation(image.id);
      onRetried(image.id);
    } catch (err) {
      setRetryError(err.message || 'สั่งแปลผลใหม่ไม่สำเร็จ');
    } finally {
      setRetrying(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteLineImage(image.id);
      setOpen(false);
      onDeleted(image.id);
    } catch (err) {
      setDeleteError(err.message || 'ลบรูปไม่สำเร็จ');
    } finally {
      setDeleting(false);
    }
  }

  const pending = aiEnabled && isPending(status);
  const pill = statusPill(status, image.ai_result, aiEnabled);
  const hasResult = image.ai_result && image.ai_result.status !== 'failed';
  const readingCount = hasResult && (status === 'processed' || status === 'deleted') ? image.ai_result.readings.length : 0;

  // what the "result" column says without opening the dialog
  let summary = '—';
  if (readingCount > 0) summary = `${readingCount} ค่า`;
  else if (status === 'failed') summary = failureShort(image.ai_result?.reason);
  const actionText = readingCount > 0 ? 'ดูผล' : status === 'failed' ? 'รายละเอียด' : 'ดูรูป';

  return (
    <tr className="photo-row">
      <td className="photo-row__thumb">
        <button type="button" className="photo-thumb" onClick={() => setOpen(true)} aria-label="เปิดดูผลแปลของรูปนี้">
          {src ? (
            <img src={src} alt="" />
          ) : (
            <span>{status === 'deleted' ? 'ลบแล้ว' : failed ? 'โหลดไม่ได้' : '…'}</span>
          )}
        </button>
      </td>
      <td data-label="ได้รับเมื่อ">
        <time dateTime={image.received_at} title={formatDateTime(image.received_at)}>
          <strong>{timeAgo(image.received_at)}</strong>
          <small>{formatDateTime(image.received_at)}</small>
        </time>
      </td>
      <td data-label="ผู้ส่ง">
        <strong>{uploader || 'ไม่ระบุ'}</strong>
        <small>{SOURCE_TEXT[image.source] ?? ''}</small>
      </td>
      <td data-label="สถานะ">
        {pill ? (
          <span className={`pill ${pill.className}`}>
            {pending && <span className="spinner" aria-hidden="true" />}
            {pill.text}
          </span>
        ) : (
          <span className="photo-row__none">—</span>
        )}
      </td>
      <td data-label="ผลแปล" className={`photo-row__summary${readingCount > 0 ? ' photo-row__summary--ok' : ''}`}>
        {summary}
      </td>
      <td className="photo-row__action">
        <button type="button" className="btn btn--outline btn--small" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {actionText}
        </button>
        {open && (
          <AiResultDialog
            image={image}
            src={src}
            status={status}
            aiEnabled={aiEnabled}
            pill={pill}
            uploader={uploader}
            retrying={retrying}
            retryError={retryError}
            onRetry={handleRetry}
            canViewResponse={user?.role === 'admin'}
            canDelete={user?.role === 'admin' && status !== 'deleted' && status !== 'processing'}
            deleting={deleting}
            deleteError={deleteError}
            onDelete={handleDelete}
            onClose={() => setOpen(false)}
          />
        )}
      </td>
    </tr>
  );
}

// Photos for one location (LINE or admin upload), one page at a time. The parent mounts it only
// for editors; the server enforces that too (403 otherwise).
export function LineImagesCard({ locationId }) {
  const [images, setImages] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [aiEnabled, setAiEnabled] = useState(true);
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const applyList = useCallback((body) => {
    setImages(body.data ?? []);
    setTotal(body.meta?.total ?? 0);
    setAiEnabled(body.meta?.ai_enabled ?? true);
    setError('');
  }, []);

  useEffect(() => {
    let cancelled = false;
    listLocationImages(locationId, { page, limit: PAGE_SIZE })
      .then((body) => !cancelled && applyList(body))
      .catch((err) => !cancelled && setError(err.message || 'โหลดรูปไม่สำเร็จ'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [locationId, page, applyList]);

  // Poll while any photo on this page waits for AI, stop once all settled: ≈ a Timer that invalidates itself.
  // A failed poll is ignored; the next tick tries again.
  const hasPending = aiEnabled && images.some((image) => isPending(image.status));
  useEffect(() => {
    if (!hasPending) return undefined;
    let cancelled = false;
    const timer = setInterval(() => {
      listLocationImages(locationId, { page, limit: PAGE_SIZE })
        .then((body) => !cancelled && applyList(body))
        .catch(() => {});
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasPending, locationId, page, applyList]);

  // Admin picks a photo: upload it, then jump to page 1 where the new row appears and polling starts
  async function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow picking the same file again
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      setUploadError('รองรับเฉพาะไฟล์ JPG, PNG และ WebP');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError('ไฟล์ใหญ่เกิน 5 MB');
      return;
    }
    setUploading(true);
    setUploadError('');
    try {
      await uploadInterpretationImage(locationId, file);
      const body = await listLocationImages(locationId, { page: 1, limit: PAGE_SIZE });
      setPage(1);
      applyList(body);
    } catch (err) {
      setUploadError(err.message || 'อัปโหลดรูปไม่สำเร็จ');
    } finally {
      setUploading(false);
    }
  }

  function markDeleted(id) {
    setImages((list) => list.map((image) => (image.id === id ? { ...image, status: 'deleted', file_url: null } : image)));
  }

  // the retry route already flipped the row to "received"; mirror it so polling starts at once
  function markRetried(id) {
    setImages((list) => list.map((image) => (image.id === id ? { ...image, status: 'received' } : image)));
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(total, page * PAGE_SIZE);

  return (
    <section className="card photo-section" aria-labelledby="line-images-title">
      <div className="photo-section__head">
        <div>
          <h2 className="card-title" id="line-images-title">
            รูปสำหรับแปลผล
            {total > 0 && <span className="photo-section__count">{total} รูป</span>}
          </h2>
          <p className="hint" style={{ marginTop: 4 }}>
            รูปจาก LINE หรือที่ผู้ดูแลระบบอัปโหลด{' '}
            {aiEnabled ? 'ระบบส่งให้ AI อ่านค่าอัตโนมัติ' : '(ยังไม่ได้เปิดใช้การแปลผลด้วย AI)'} รูปที่แปลผลสำเร็จจะถูกลบอัตโนมัติหลัง 24
            ชม. แต่ผลแปลยังเก็บไว้
          </p>
        </div>
        {isAdmin && (
          <div className="photo-section__upload">
            <input
              ref={inputRef}
              type="file"
              accept={IMAGE_TYPES.join(',')}
              onChange={handleFile}
              hidden
              aria-label="เลือกรูปเพื่อแปลผลด้วย AI"
            />
            <button
              type="button"
              className="btn btn--accent btn--small"
              onClick={() => inputRef.current?.click()}
              disabled={uploading || !aiEnabled}
            >
              <IconUpload size={16} />
              {uploading ? 'กำลังอัปโหลด...' : 'อัปโหลดรูป'}
            </button>
            <span className="hint">JPG, PNG, WebP ไม่เกิน 5 MB</span>
          </div>
        )}
      </div>
      {uploadError && (
        <p className="form-error" role="alert">
          {uploadError}
        </p>
      )}

      {loading ? (
        <p className="hint">กำลังโหลด...</p>
      ) : error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : images.length === 0 ? (
        <p className="photo-section__empty">
          ยังไม่มีรูปสำหรับแปลผล{isAdmin && aiEnabled ? ' กด "อัปโหลดรูป" หรือส่งรูปผ่าน LINE ได้เลย' : ' ส่งรูปผ่าน LINE ได้เลย'}
        </p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="photo-table">
              <thead>
                <tr>
                  <th scope="col" className="photo-table__thumb">
                    <span className="visually-hidden">รูป</span>
                  </th>
                  <th scope="col">ได้รับเมื่อ</th>
                  <th scope="col">ผู้ส่ง</th>
                  <th scope="col">สถานะ</th>
                  <th scope="col">ผลแปล</th>
                  <th scope="col" className="photo-table__action">
                    <span className="visually-hidden">เปิดดู</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {images.map((image) => (
                  <PhotoRow
                    key={image.id}
                    image={image}
                    aiEnabled={aiEnabled}
                    onRetried={markRetried}
                    onDeleted={markDeleted}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <nav className="photo-pager" aria-label="เลือกหน้ารูป">
            <span className="hint">
              แสดง {first}–{last} จาก {total} รูป
            </span>
            <div className="photo-pager__buttons">
              <button
                type="button"
                className="btn btn--outline btn--small"
                onClick={() => setPage((p) => p - 1)}
                disabled={page <= 1}
              >
                <IconChevronLeft size={16} />
                ก่อนหน้า
              </button>
              <span className="photo-pager__page">
                {page} / {pageCount}
              </span>
              <button
                type="button"
                className="btn btn--outline btn--small"
                onClick={() => setPage((p) => p + 1)}
                disabled={page >= pageCount}
              >
                ถัดไป
                <IconChevronRight size={16} />
              </button>
            </div>
          </nav>
        </>
      )}
    </section>
  );
}
