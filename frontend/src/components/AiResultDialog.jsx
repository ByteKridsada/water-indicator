import { useEffect, useRef, useState } from 'react';
import { formatDateTime, timeAgo } from '../lib/format.js';
import { SOURCE_TEXT, failureText } from '../lib/aiLabels.js';
import { AiResponseDialog } from './AiResponseDialog.jsx';
import { IconClose } from './icons.jsx';

// The photo and what AI read from it, side by side so the values can be checked by eye.
// The parent renders this only while a row is open and unmounts it on onClose.
// Layout: sticky header (close) / scrolling body (photo | verdict + readings) / sticky action bar.
export function AiResultDialog({
  image,
  src,
  status,
  aiEnabled,
  pill,
  uploader,
  retrying,
  retryError,
  onRetry,
  canDelete,
  canViewResponse,
  deleting,
  deleteError,
  onDelete,
  onClose,
}) {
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
  const canRetry = status === 'failed' && canViewResponse; // canViewResponse is the admin flag
  const hasActions = canRetry || canViewResponse || canDelete;
  const titleId = `ai-result-title-${image.id}`;

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog--result"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <div className="ai-sheet">
        <header className="ai-sheet__head">
          <div>
            <h2 className="dialog__title" id={titleId}>
              ผลแปลจาก AI
            </h2>
            <p className="ai-sheet__meta">
              <time dateTime={image.received_at}>
                {formatDateTime(image.received_at)} ({timeAgo(image.received_at)})
              </time>
              <span>
                {uploader || 'ไม่ระบุผู้ส่ง'} · {SOURCE_TEXT[image.source] ?? ''}
              </span>
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={() => dialogRef.current?.close()} aria-label="ปิด">
            <IconClose size={18} />
          </button>
        </header>

        <div className="ai-sheet__body">
          <figure className="ai-sheet__photo">
            {src ? (
              <img src={src} alt={`รูปสำหรับแปลผล เมื่อ ${formatDateTime(image.received_at)}`} />
            ) : (
              <figcaption>{status === 'deleted' ? 'รูปต้นฉบับถูกลบแล้ว' : 'ยังไม่มีรูปให้แสดง'}</figcaption>
            )}
          </figure>

          <div className="ai-sheet__detail">
            {/* verdict: one block that answers "what happened to this photo" */}
            <section className={`ai-verdict${readings.length > 0 ? ' ai-verdict--ok' : ''}`}>
              {readings.length > 0 ? (
                <>
                  <p className="ai-verdict__count" aria-hidden="true">
                    {readings.length}
                  </p>
                  <div>
                    <h3>อ่านได้ {readings.length} ค่า</h3>
                    {pill && <span className={`pill ${pill.className}`}>{pill.text}</span>}
                    {aiResult.brand_guess && <p className="hint">ยี่ห้อที่ AI คาด: {aiResult.brand_guess}</p>}
                  </div>
                </>
              ) : (
                <div>
                  {pill && (
                    <span className={`pill ${pill.className}`}>
                      {waiting && <span className="spinner" aria-hidden="true" />}
                      {pill.text}
                    </span>
                  )}
                  {status === 'failed' && <h3>{failureText(aiResult?.reason)}</h3>}
                  {waiting && (
                    <div className="ai-progress" role="status">
                      <h3>AI กำลังอ่านค่าจากรูป</h3>
                      <span className="ai-progress__bar" aria-hidden="true" />
                      <p className="hint">อาจใช้เวลาราว 1–2 นาที ผลจะแสดงที่นี่ทันทีเมื่อเสร็จ ไม่ต้องรีเฟรชหน้า</p>
                    </div>
                  )}
                  {!aiEnabled && pendingStatus && <p className="hint">ยังไม่ได้เปิดใช้การแปลผลด้วย AI รูปนี้จะยังไม่มีผลแปล</p>}
                  {status === 'deleted' && <p className="hint">ไม่มีผลแปลที่เก็บไว้สำหรับรูปนี้</p>}
                </div>
              )}
            </section>

            {status === 'deleted' && readings.length > 0 && <p className="hint">รูปต้นฉบับถูกลบแล้ว ผลแปลยังเก็บไว้</p>}
            {status === 'processed' && image.expires_at && (
              <p className="hint">รูปต้นฉบับจะถูกลบอัตโนมัติเมื่อ {formatDateTime(image.expires_at)} ผลแปลยังเก็บไว้</p>
            )}

            {readings.length > 0 && (
              <>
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
                <p className="hint">ค่าจาก AI เป็นค่าประมาณ ยังไม่ถูกบันทึกเป็นค่าตัวชี้วัด</p>
              </>
            )}

            {(retryError || deleteError) && (
              <p className="form-error" role="alert">
                {retryError || deleteError}
              </p>
            )}
          </div>
        </div>

        {hasActions && (
          <footer className={`ai-sheet__foot${confirmingDelete ? ' ai-sheet__foot--danger' : ''}`}>
            {confirmingDelete ? (
              <>
                <p>ลบรูปนี้ถาวร ผลแปลยังเก็บไว้ แต่กู้รูปคืนหรือแปลผลใหม่ไม่ได้</p>
                <div className="ai-sheet__actions">
                  <button
                    type="button"
                    className="btn btn--outline btn--small"
                    onClick={() => setConfirmingDelete(false)}
                    disabled={deleting}
                  >
                    ยกเลิก
                  </button>
                  <button type="button" className="btn btn--danger-solid btn--small" onClick={onDelete} disabled={deleting}>
                    {deleting ? 'กำลังลบ...' : 'ยืนยันลบรูป'}
                  </button>
                </div>
              </>
            ) : (
              <>
                {canDelete ? (
                  <button type="button" className="btn-text btn-text--danger" onClick={() => setConfirmingDelete(true)}>
                    ลบรูปต้นฉบับ
                  </button>
                ) : (
                  <span />
                )}
                <div className="ai-sheet__actions">
                  {canViewResponse && (
                    <button type="button" className="btn btn--outline btn--small" onClick={() => setShowResponse(true)}>
                      ดู response จาก AI
                    </button>
                  )}
                  {canRetry && (
                    <button type="button" className="btn btn--accent btn--small" onClick={onRetry} disabled={retrying}>
                      {retrying ? 'กำลังส่งคำสั่ง...' : 'แปลผลใหม่'}
                    </button>
                  )}
                </div>
              </>
            )}
          </footer>
        )}
      </div>
      {showResponse && <AiResponseDialog imageId={image.id} onClose={() => setShowResponse(false)} />}
    </dialog>
  );
}
