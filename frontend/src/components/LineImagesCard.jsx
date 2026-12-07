import { useEffect, useRef, useState } from 'react';
import {
  deleteLineImage,
  fetchLocationPhotoUrl,
  listLocationImages,
  retryImageInterpretation,
  uploadInterpretationImage,
} from '../api/locations.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime, timeAgo } from '../lib/format.js';
import { AiResultDialog } from './AiResultDialog.jsx';
import { IconUpload } from './icons.jsx';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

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

const isPending = (status) => status === 'received' || status === 'processing';
// how often the list refreshes while AI is still working
const POLL_MS = 4000;

// One thumbnail. It loads its own blob and revokes the object URL on unmount, like a
// SwiftUI view owning an image loader that is released when the view goes away.
function Photo({ image, aiEnabled, onRetried, onDeleted }) {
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
  // the tile only summarizes; readings, failure reason and retry live in the dialog
  const action = readingCount > 0 ? `ดูผลแปล ${readingCount} ค่า` : status === 'failed' ? 'ดูรายละเอียด' : 'ดูรูป';

  return (
    <li className="photo-tile">
      <button type="button" className="photo-tile__open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span className="photo-tile__frame">
          {src ? (
            <img src={src} alt={`รูปสำหรับแปลผล เมื่อ ${formatDateTime(image.received_at)}`} />
          ) : (
            <span className="photo-tile__placeholder">
              {status === 'deleted' ? 'รูปถูกลบแล้ว' : failed ? 'โหลดรูปไม่สำเร็จ' : 'กำลังโหลด...'}
            </span>
          )}
        </span>
        <span className="photo-tile__meta">
          <time dateTime={image.received_at} title={formatDateTime(image.received_at)}>
            {timeAgo(image.received_at)}
          </time>
          {uploader && <span>{uploader}</span>}
        </span>
        {pill && (
          <span className={`pill ${pill.className}`}>
            {pending && <span className="spinner" aria-hidden="true" />}
            {pill.text}
          </span>
        )}
        <span className="photo-tile__action">{action}</span>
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
    </li>
  );
}

// Photos sent through LINE for one location. The parent mounts it only for editors;
// the server enforces that too (403 otherwise).
export function LineImagesCard({ locationId }) {
  const [images, setImages] = useState([]);
  const [total, setTotal] = useState(0);
  const [aiEnabled, setAiEnabled] = useState(true);
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    // initial state is already loading; the parent keeps one card per location
    listLocationImages(locationId)
      .then((body) => {
        if (cancelled) return;
        setImages(body.data ?? []);
        setTotal(body.meta?.total ?? 0);
        setAiEnabled(body.meta?.ai_enabled ?? true);
      })
      .catch((err) => !cancelled && setError(err.message || 'โหลดรูปไม่สำเร็จ'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [locationId]);

  // Poll while any photo waits for AI, stop once all settled: ≈ a Timer that invalidates itself.
  // A failed poll is ignored; the next tick tries again.
  const hasPending = aiEnabled && images.some((image) => isPending(image.status));
  useEffect(() => {
    if (!hasPending) return undefined;
    let cancelled = false;
    const timer = setInterval(() => {
      listLocationImages(locationId)
        .then((body) => !cancelled && setImages(body.data ?? []))
        .catch(() => {});
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasPending, locationId]);

  // the retry route already flipped the row to "received"; mirror it so polling starts at once
  // Admin picks a photo: upload it, then reload the list so the new tile appears and polling starts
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
      const body = await listLocationImages(locationId);
      setImages(body.data ?? []);
      setTotal(body.meta?.total ?? 0);
      setAiEnabled(body.meta?.ai_enabled ?? true);
      setError('');
    } catch (err) {
      setUploadError(err.message || 'อัปโหลดรูปไม่สำเร็จ');
    } finally {
      setUploading(false);
    }
  }

  function markDeleted(id) {
    setImages((list) => list.map((image) => (image.id === id ? { ...image, status: 'deleted', file_url: null } : image)));
  }

  function markRetried(id) {
    setImages((list) => list.map((image) => (image.id === id ? { ...image, status: 'received' } : image)));
  }

  return (
    <section className="card" aria-labelledby="line-images-title">
      <div>
        <h2 className="card-title" id="line-images-title">
          รูปสำหรับแปลผล
        </h2>
        <p className="hint" style={{ marginTop: 4 }}>
          รูปที่สมาชิกส่งเข้ามาทาง LINE หรือที่ผู้ดูแลระบบอัปโหลดสำหรับจุดนี้ {aiEnabled ? 'ระบบส่งรูปให้ AI อ่านค่าอัตโนมัติ' : 'ขณะนี้ยังไม่ได้เปิดใช้การแปลผลด้วย AI'} รูปที่แปลผลสำเร็จจะถูกลบอัตโนมัติหลัง 24 ชม. แต่ผลแปลยังเก็บไว้
        </p>
      </div>
      {isAdmin && (
        <div className="line-images__upload">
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
            className="btn btn--outline btn--small"
            onClick={() => inputRef.current?.click()}
            disabled={uploading || !aiEnabled}
          >
            <IconUpload size={16} />
            {uploading ? 'กำลังอัปโหลด...' : 'อัปโหลดรูปเพื่อแปลผล'}
          </button>
          <p className="hint">
            {aiEnabled ? 'JPG, PNG หรือ WebP ขนาดไม่เกิน 5 MB ไม่ต้องส่งผ่าน LINE' : 'ยังไม่ได้เปิดใช้การแปลผลด้วย AI'}
          </p>
          {uploadError && (
            <p className="form-error" role="alert">
              {uploadError}
            </p>
          )}
        </div>
      )}
      {loading ? (
        <p className="hint">กำลังโหลด...</p>
      ) : error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : images.length === 0 ? (
        <p className="hint">ยังไม่มีรูปสำหรับแปลผล</p>
      ) : (
        <>
          <ul className="photo-grid">
            {images.map((image) => (
              <Photo key={image.id} image={image} aiEnabled={aiEnabled} onRetried={markRetried} onDeleted={markDeleted} />
            ))}
          </ul>
          {total > images.length && <p className="hint">แสดง {images.length} จาก {total} รูป</p>}
        </>
      )}
    </section>
  );
}
