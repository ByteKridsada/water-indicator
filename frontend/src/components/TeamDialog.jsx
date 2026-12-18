import { useEffect, useRef, useState } from 'react';
import { createTeam, deleteTeam, setTeamStripBrand, updateTeam } from '../api/teams.js';
import { formatDate } from '../lib/format.js';

// Add / edit / delete form for one team, in a native modal <dialog> (same approach as UserEditDialog).
// `team` is null when adding. The parent renders this only while open and unmounts it on onClose.
// Callbacks: onSaved(team) after a create or update, onDeleted(team) after a delete.
export function TeamDialog({ team, brands, onClose, onSaved, onDeleted }) {
  const dialogRef = useRef(null);
  const [name, setName] = useState(team?.team_name || '');
  // '' = no pick, so the team follows the default brand
  const [brandId, setBrandId] = useState(team?.strip_brand_id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Open as a modal on mount ≈ presenting a .sheet in SwiftUI.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const isEdit = Boolean(team);
  const defaultBrand = brands.find((b) => b.is_default);
  const trimmed = name.trim();
  const dirty = !isEdit || trimmed !== team.team_name || brandId !== (team.strip_brand_id || '');

  function handleCancel(e) {
    if (busy) e.preventDefault();
  }

  function handleBackdropClick(e) {
    // the dialog element has no padding, so a click whose target is the dialog itself hit the backdrop
    if (e.target === dialogRef.current && !busy) dialogRef.current.close();
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!trimmed) {
      setError('กรุณากรอกชื่อทีม');
      return;
    }
    if (!dirty) return;
    setError('');
    setBusy(true);
    try {
      let saved;
      if (isEdit) {
        const changes = {};
        if (trimmed !== team.team_name) changes.team_name = trimmed;
        if (brandId !== (team.strip_brand_id || '')) changes.strip_brand_id = brandId || null;
        saved = await updateTeam(team.id, changes);
      } else {
        saved = await createTeam(trimmed);
        if (brandId) saved = await setTeamStripBrand(saved.id, brandId);
      }
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err.message || 'บันทึกข้อมูลไม่สำเร็จ');
      setBusy(false);
    }
  }

  async function handleDelete() {
    const message =
      `ลบทีม "${team.team_name}"?\n\n` +
      `สมาชิก ${team.member_count} คน และจุดตรวจวัด ${team.location_count} จุด จะกลายเป็น "ไม่มีทีม" ` +
      'สมาชิกเหล่านั้นจะแก้ไขจุดตรวจวัดไม่ได้จนกว่าจะกำหนดทีมใหม่ (จุดตรวจวัดไม่ถูกลบ)';
    if (!window.confirm(message)) return;
    setError('');
    setBusy(true);
    try {
      await deleteTeam(team.id);
      onDeleted(team);
      onClose();
    } catch (err) {
      setError(err.message || 'ลบทีมไม่สำเร็จ');
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby="team-dialog-title"
      onCancel={handleCancel}
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <form className="dialog__body" onSubmit={handleSubmit}>
        <fieldset disabled={busy} className="stack" style={{ gap: 18 }}>
          <header className="dialog__header">
            <div style={{ minWidth: 0 }}>
              <h2 className="dialog__title" id="team-dialog-title">
                {isEdit ? team.team_name : 'เพิ่มทีม'}
              </h2>
              <p className="dialog__sub">{isEdit ? 'แก้ไขข้อมูลทีม' : 'ตั้งชื่อทีมและเลือกยี่ห้อแถบวัดที่ทีมใช้'}</p>
            </div>
          </header>

          {isEdit && (
            <dl className="profile-summary">
              <dt>สมาชิก</dt>
              <dd>{team.member_count} คน</dd>
              <dt>จุดตรวจวัด</dt>
              <dd>{team.location_count} จุด</dd>
              <dt>สร้างเมื่อ</dt>
              <dd>{team.created_at ? formatDate(team.created_at) : '—'}</dd>
            </dl>
          )}

          <div className="field">
            <label htmlFor="team-dialog-name">ชื่อทีม</label>
            <input
              id="team-dialog-name"
              className="input"
              type="text"
              maxLength={255}
              required
              autoFocus={!isEdit}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="team-dialog-brand">ยี่ห้อแถบวัด</label>
            <select
              id="team-dialog-brand"
              className="select"
              value={brandId}
              onChange={(e) => setBrandId(e.target.value)}
            >
              <option value="">
                {defaultBrand ? `ใช้ค่าเริ่มต้น (${defaultBrand.name})` : 'ใช้ค่าเริ่มต้น (ยังไม่ได้ตั้งยี่ห้อค่าเริ่มต้น)'}
              </option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="form-actions team-dialog__actions">
            {isEdit && (
              <button type="button" className="btn btn--danger" onClick={handleDelete}>
                ลบทีม
              </button>
            )}
            <span className="team-dialog__spacer" />
            <button type="button" className="btn btn--quiet" onClick={() => dialogRef.current?.close()}>
              ยกเลิก
            </button>
            <button type="submit" className="btn btn--primary" disabled={!dirty}>
              {busy ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}
