import { useEffect, useState } from 'react';
import { fetchLocationPhotoUrl, listLocationImages } from '../api/locations.js';
import { formatDateTime, timeAgo } from '../lib/format.js';

// One thumbnail. It loads its own blob and revokes the object URL on unmount, like a
// SwiftUI view owning an image loader that is released when the view goes away.
function Photo({ image }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);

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
          รูปที่สมาชิกส่งเข้ามาทาง LINE สำหรับจุดนี้ ขณะนี้ระบบยังไม่ลบรูปอัตโนมัติ (การลบหลัง 24 ชม. ยังไม่เปิดใช้งาน)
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
