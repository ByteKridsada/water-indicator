import { useEffect, useState } from 'react';
import { fetchLocationPhotoUrl, listLocationImages, retryImageInterpretation } from '../api/locations.js';
import { formatDateTime, timeAgo } from '../lib/format.js';

const FAILURE_REASONS = {
  not_a_strip: 'ไม่พบแถบวัดในรูป',
  file_missing: 'ไม่พบไฟล์รูป',
  invalid_output: 'AI ตอบกลับในรูปแบบที่อ่านไม่ได้',
};

// Pick the pill from images.status first: after a retry the image is "received" while its
// latest ai_result is still the old failed one. ai_result only decides once it is processed.
function statusPill(status, aiResult) {
  if (status === 'received' || status === 'processing') return { text: 'รอแปลผล', className: 'pill--neutral' };
  if (status === 'failed') return { text: 'แปลผลไม่สำเร็จ', className: 'pill--neutral' };
  if (status === 'processed' && aiResult) {
    if (aiResult.status === 'success') return { text: 'แปลผลแล้ว', className: 'pill--teal' };
    if (aiResult.status === 'low_confidence') {
      return { text: 'แปลผลแล้ว · ความมั่นใจต่ำ', className: 'pill--indigo' };
    }
  }
  return null;
}

// One thumbnail. It loads its own blob and revokes the object URL on unmount, like a
// SwiftUI view owning an image loader that is released when the view goes away.
function Photo({ image }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  // local copy so a successful retry can flip the tile to "received" without a refetch
  const [status, setStatus] = useState(image.status);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');

  useEffect(() => {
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
      setStatus('received');
    } catch (err) {
      setRetryError(err.message || 'สั่งแปลผลใหม่ไม่สำเร็จ');
    } finally {
      setRetrying(false);
    }
  }

  const aiResult = image.ai_result;
  const pill = statusPill(status, aiResult);
  const readings = status === 'processed' ? (aiResult?.readings ?? []) : [];

  return (
    <li className="photo-tile">
      <div className="photo-tile__frame">
        {src ? (
          <img src={src} alt={`รูปที่ส่งผ่าน LINE เมื่อ ${formatDateTime(image.received_at)}`} />
        ) : (
          <span className="photo-tile__placeholder">{failed ? 'โหลดรูปไม่สำเร็จ' : 'กำลังโหลด...'}</span>
        )}
      </div>
      <div className="photo-tile__meta">
        <time dateTime={image.received_at} title={formatDateTime(image.received_at)}>
          {timeAgo(image.received_at)}
        </time>
        {uploader && <span>{uploader}</span>}
      </div>
      {pill && (
        <div className="photo-tile__ai">
          <span className={`pill ${pill.className}`}>{pill.text}</span>
          {status === 'failed' && (
            <span className="photo-tile__note">
              {FAILURE_REASONS[aiResult?.reason] ?? 'เกิดข้อผิดพลาดระหว่างแปลผล'}
            </span>
          )}
          {readings.length > 0 && (
            <>
              <ul className="photo-tile__readings">
                {readings.map((r, i) => (
                  <li key={`${r.parameter}-${i}`}>
                    {r.parameter}: {r.value_text}
                    {r.unit ? ` ${r.unit}` : ''}
                  </li>
                ))}
              </ul>
              <span className="photo-tile__note">ค่าจาก AI เป็นค่าประมาณ ยังไม่ถูกบันทึกเป็นค่าตัวชี้วัด</span>
            </>
          )}
          {status === 'failed' && (
            <button type="button" className="btn btn--outline" onClick={handleRetry} disabled={retrying}>
              แปลผลใหม่
            </button>
          )}
          {retryError && (
            <span className="form-error" role="alert">
              {retryError}
            </span>
          )}
        </div>
      )}
    </li>
  );
}

// Photos sent through LINE for one location. The parent mounts it only for editors;
// the server enforces that too (403 otherwise).
export function LineImagesCard({ locationId }) {
  const [images, setImages] = useState([]);
  const [total, setTotal] = useState(0);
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
      })
      .catch((err) => !cancelled && setError(err.message || 'โหลดรูปไม่สำเร็จ'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [locationId]);

  return (
    <section className="card" aria-labelledby="line-images-title">
      <div>
        <h2 className="card-title" id="line-images-title">
          รูปที่ส่งผ่าน LINE
        </h2>
        <p className="hint" style={{ marginTop: 4 }}>
          รูปที่สมาชิกส่งเข้ามาทาง LINE สำหรับจุดนี้ ระบบส่งรูปให้ AI อ่านค่าอัตโนมัติ ขณะนี้ระบบยังไม่ลบรูปอัตโนมัติ
        </p>
      </div>
      {loading ? (
        <p className="hint">กำลังโหลด...</p>
      ) : error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : images.length === 0 ? (
        <p className="hint">ยังไม่มีรูปที่ส่งผ่าน LINE</p>
      ) : (
        <>
          <ul className="photo-grid">
            {images.map((image) => (
              <Photo key={image.id} image={image} />
            ))}
          </ul>
          {total > images.length && <p className="hint">แสดง {images.length} จาก {total} รูป</p>}
        </>
      )}
    </section>
  );
}
