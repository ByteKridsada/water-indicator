import { useEffect, useRef, useState } from 'react';
import { formatDateTime, timeAgo } from '../lib/format.js';
import { AiResponseDialog } from './AiResponseDialog.jsx';

const FAILURE_REASONS = {
  not_a_strip: 'ไม่พบแถบวัดในรูป',
  file_missing: 'ไม่พบไฟล์รูป',
  invalid_output: 'AI ตอบกลับในรูปแบบที่อ่านไม่ได้',
  provider_error: 'AI ตอบไม่สำเร็จหรือใช้เวลานานเกินไป ลองแปลผลใหม่อีกครั้ง',
};

// The photo and what AI read from it, side by side so the values can be checked by eye.
// The parent renders this only while a tile is open and unmounts it on onClose.
export function AiResultDialog({ image, src, status, aiEnabled, pill, uploader, retrying, retryError, onRetry, canDelete, canViewResponse, deleting, deleteError, onDelete, onClose }) {
  const dialogRef = useRef(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showResponse, setShowResponse] = useState(false);

  // Open as a modal on mount ≈ presenting a .sheet in SwiftUI (same pattern as UserEditDialog).
  // No cleanup close(): it would fire "close" and unmount the dialog again under StrictMode.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function handleBackdropClick(e) {
    // the dialog element has no padding, so a click whose target is the dialog itself hit the backdrop
    if (e.target === dialogRef.current) dialogRef.current.close();
  }

  const aiResult = image.ai_result;
  // a deleted photo keeps the readings it produced
  const hasReadings = (status === 'processed' || status === 'deleted') && aiResult && aiResult.status !== 'failed';
  const readings = hasReadings ? aiResult.readings : [];
  const pendingStatus = status === 'received' || status === 'processing';
  const waiting = aiEnabled && pendingStatus;
  const titleId = `ai-result-title-${image.id}`;

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog--result"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <div className="dialog__body ai-result">
        <header className="ai-result__header">
          <div>
            <h2 className="dialog__title" id={titleId}>
              ผลแปลจาก AI
            </h2>
            <p className="ai-result__meta">
              <time dateTime={image.received_at}>
                {formatDateTime(image.received_at)} ({timeAgo(image.received_at)})
              </time>
              {uploader && <span>ส่งโดย {uploader}</span>}
            </p>
          </div>
          <button type="button" className="btn btn--quiet btn--small" onClick={() => dialogRef.current?.close()}>
            ปิด
          </button>
        </header>

        <div className="ai-result__columns">
          <div className="ai-result__photo">
            {src ? (
              <img src={src} alt={`รูปสำหรับแปลผล เมื่อ ${formatDateTime(image.received_at)}`} />
            ) : (
              <span className="photo-tile__placeholder">
                {status === 'deleted' ? 'รูปต้นฉบับถูกลบแล้ว' : 'ยังไม่มีรูปให้แสดง'}
              </span>
            )}
          </div>

          <div className="ai-result__detail">
            {pill && (
              <span className={`pill ${pill.className}`}>
                {waiting && <span className="spinner" aria-hidden="true" />}
                {pill.text}
              </span>
            )}

            {status === 'failed' && (
              <>
                <p>{FAILURE_REASONS[aiResult?.reason] ?? 'เกิดข้อผิดพลาดระหว่างแปลผล'}</p>
                <button type="button" className="btn btn--outline" onClick={onRetry} disabled={retrying}>
                  {retrying ? 'กำลังส่งคำสั่ง...' : 'แปลผลใหม่'}
                </button>
              </>
            )}

            {waiting && (
              <div className="ai-progress" role="status">
                <p>AI กำลังอ่านค่าจากรูป อาจใช้เวลาราว 1–2 นาที</p>
                <span className="ai-progress__bar" aria-hidden="true" />
                <p className="hint">ผลจะแสดงที่นี่ทันทีเมื่อเสร็จ ไม่ต้องรีเฟรชหน้า</p>
              </div>
            )}

            {status === 'processed' && image.expires_at && (
              <p className="hint">
                รูปต้นฉบับจะถูกลบอัตโนมัติเมื่อ {formatDateTime(image.expires_at)} ผลแปลยังเก็บไว้
              </p>
            )}

            {status === 'deleted' && <p className="hint">รูปต้นฉบับถูกลบแล้ว ผลแปลยังเก็บไว้</p>}

            {!aiEnabled && pendingStatus && <p className="hint">ยังไม่ได้เปิดใช้การแปลผลด้วย AI รูปนี้จะยังไม่มีผลแปล</p>}

            {status === 'deleted' && readings.length === 0 && (
              <p className="hint">ไม่มีผลแปลที่เก็บไว้สำหรับรูปนี้</p>
            )}

            {retryError && (
              <p className="form-error" role="alert">
                {retryError}
              </p>
            )}

            {readings.length > 0 && (
              <>
                {aiResult.brand_guess && <p className="hint">ยี่ห้อที่ AI คาด: {aiResult.brand_guess}</p>}
                <h3 className="dialog__section-title">ค่าที่อ่านได้ {readings.length} รายการ</h3>
                <p className="hint">ค่าจาก AI เป็นค่าประมาณ ยังไม่ถูกบันทึกเป็นค่าตัวชี้วัด</p>
                <ul className="ai-readings">
                  {readings.map((r, i) => {
                    const percent = Math.round(r.confidence * 100);
                    return (
                      <li key={`${r.parameter}-${i}`} className="ai-reading">
                        <span className="ai-reading__name">{r.parameter}</span>
                        <span className={`ai-reading__value${r.value == null ? ' ai-reading__value--text' : ''}`}>
                          <span className={r.value == null ? undefined : 'num'}>{r.value_text}</span>
                          {r.unit && <small>{r.unit}</small>}
                        </span>
                        <span className="ai-reading__confidence">มั่นใจ {percent}%</span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}

            {canViewResponse && (
              <button type="button" className="btn btn--outline btn--small" onClick={() => setShowResponse(true)}>
                ดู response จาก AI
              </button>
            )}

            {deleteError && (
              <p className="form-error" role="alert">
                {deleteError}
              </p>
            )}

            {canDelete && !confirmingDelete && (
              <button type="button" className="btn btn--danger btn--small" onClick={() => setConfirmingDelete(true)}>
                ลบรูปต้นฉบับ
              </button>
            )}

            {canDelete && confirmingDelete && (
              <div className="ai-delete-confirm" role="group" aria-label="ยืนยันการลบรูป">
                <p>ลบรูปนี้ถาวร ผลแปลยังเก็บไว้ แต่กู้รูปคืนหรือแปลผลใหม่ไม่ได้</p>
                <div className="ai-delete-confirm__actions">
                  <button type="button" className="btn btn--danger btn--small" onClick={onDelete} disabled={deleting}>
                    {deleting ? 'กำลังลบ...' : 'ยืนยันลบรูป'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--outline btn--small"
                    onClick={() => setConfirmingDelete(false)}
                    disabled={deleting}
                  >
                    ยกเลิก
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {showResponse && <AiResponseDialog imageId={image.id} onClose={() => setShowResponse(false)} />}
    </dialog>
  );
}
