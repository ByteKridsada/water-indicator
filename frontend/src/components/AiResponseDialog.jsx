import { useEffect, useRef, useState } from 'react';
import { listAiResponses } from '../api/locations.js';
import { formatDateTime } from '../lib/format.js';
import { IconClose } from './icons.jsx';

const STATUS_TEXT = { success: 'แปลผลแล้ว', low_confidence: 'ความมั่นใจต่ำ', failed: 'ไม่สำเร็จ' };

// The model's answer is JSON inside a string; show it formatted when it parses, as-is otherwise
function prettyText(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

// Admin-only sheet with every AI attempt for one photo: what was sent back and what we kept.
// Same presentation pattern as AiResultDialog: native dialog opened as modal on mount.
export function AiResponseDialog({ imageId, onClose }) {
  const dialogRef = useRef(null);
  const [attempts, setAttempts] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let cancelled = false;
    listAiResponses(imageId)
      .then((data) => !cancelled && setAttempts(data))
      .catch((err) => !cancelled && setError(err.message || 'โหลด response ไม่สำเร็จ'));
    return () => {
      cancelled = true;
    };
  }, [imageId]);

  function handleBackdropClick(e) {
    if (e.target === dialogRef.current) dialogRef.current.close();
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog--result"
      aria-labelledby="ai-response-title"
      // the parent dialog also listens for close; stop it bubbling so only this sheet closes
      onClose={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onClick={handleBackdropClick}
    >
      <div className="ai-sheet">
        <header className="ai-sheet__head">
          <div>
            <h2 className="dialog__title" id="ai-response-title">
              Response จาก AI
            </h2>
            <p className="ai-sheet__meta">
              <span>เห็นเฉพาะผู้ดูแลระบบ ข้อมูลนี้ไม่ถูกส่งให้สมาชิก</span>
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={() => dialogRef.current?.close()} aria-label="ปิด">
            <IconClose size={18} />
          </button>
        </header>
        <div className="ai-sheet__body ai-sheet__body--flow">

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {!attempts && !error && <p className="hint">กำลังโหลด...</p>}
        {attempts && attempts.length === 0 && <p className="hint">ยังไม่มี response จาก AI สำหรับรูปนี้</p>}

        {attempts?.map((a, i) => {
          const { text, ...saved } = a.response ?? {};
          return (
            <details key={a.id} className="ai-attempt" open={i === 0}>
              <summary>
                <strong>{STATUS_TEXT[a.status] ?? a.status}</strong>
                <span>{formatDateTime(a.created_at)}</span>
                <span>{a.provider}</span>
                {a.confidence !== null && <span>มั่นใจต่ำสุด {Math.round(a.confidence * 100)}%</span>}
              </summary>
              {typeof text === 'string' ? (
                <>
                  <h3 className="dialog__section-title">ข้อความที่ AI ตอบกลับมา</h3>
                  <pre className="ai-attempt__code">{prettyText(text)}</pre>
                </>
              ) : (
                <p className="hint">การลองครั้งนี้ไม่ได้เก็บข้อความดิบจาก AI ไว้ (เก็บเฉพาะข้อมูลที่ผ่านการตรวจแล้ว)</p>
              )}
              <h3 className="dialog__section-title">ข้อมูลที่ระบบบันทึก</h3>
              <pre className="ai-attempt__code">{JSON.stringify(saved, null, 2)}</pre>
            </details>
          );
        })}
        </div>
      </div>
    </dialog>
  );
}
