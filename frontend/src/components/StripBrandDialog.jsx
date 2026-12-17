import { useEffect, useRef, useState } from 'react';
import { createStripBrand, updateStripBrand, uploadStripBrandChart } from '../api/stripBrands.js';

// Add / edit form for one strip brand, in a native modal <dialog> (same approach as UserEditDialog).
// `brand` is null when adding. The parent renders this only while open and unmounts it on onClose.
export function StripBrandDialog({ brand, onClose, onSaved }) {
  const dialogRef = useRef(null);
  // The brand being edited. After a create whose chart upload failed, this becomes the
  // created brand so a retry doesn't create a second one (≈ a @State copy of the input model).
  const [current, setCurrent] = useState(brand);
  const [name, setName] = useState(brand?.name || '');
  const [description, setDescription] = useState(brand?.description || '');
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Open as a modal on mount ≈ presenting a .sheet in SwiftUI.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Preview of the chosen file; the object URL is revoked when the file changes or on unmount.
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const isEdit = Boolean(current);
  // On add the image is required; on edit a chart already exists, so it is optional.
  const needsImage = !isEdit;

  function handleCancel(e) {
    if (saving) e.preventDefault();
  }

  function handleBackdropClick(e) {
    if (e.target === dialogRef.current && !saving) dialogRef.current.close();
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('กรุณากรอกชื่อยี่ห้อ');
      return;
    }
    if (needsImage && !file) {
      setError('กรุณาเลือกรูปแผ่นเทียบสี');
      return;
    }
    setError('');
    setSaving(true);
    let saved = current;
    try {
      if (!saved) {
        saved = await createStripBrand({ name: trimmedName, description: description.trim() || null });
        // keep it: if the chart upload below fails, the dialog stays open in edit mode for this brand
        setCurrent(saved);
        onSaved(saved);
      } else {
        const changes = {};
        if (trimmedName !== saved.name) changes.name = trimmedName;
        if (description.trim() !== (saved.description || '')) changes.description = description.trim() || null;
        if (Object.keys(changes).length > 0) {
          saved = await updateStripBrand(saved.id, changes);
          setCurrent(saved);
          onSaved(saved);
        }
      }
      if (file) {
        saved = await uploadStripBrandChart(saved.id, file);
        setCurrent(saved);
        onSaved(saved);
      }
      onClose();
    } catch (err) {
      setError(err.message || 'บันทึกข้อมูลไม่สำเร็จ');
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby="strip-brand-title"
      onCancel={handleCancel}
      onClose={onClose}
      onClick={handleBackdropClick}
    >
      <form className="dialog__body" onSubmit={handleSubmit}>
        <fieldset disabled={saving} className="stack" style={{ gap: 18 }}>
          <header className="dialog__header">
            <div style={{ minWidth: 0 }}>
              <h2 className="dialog__title" id="strip-brand-title">
                {isEdit ? 'แก้ไขยี่ห้อแถบวัด' : 'เพิ่มยี่ห้อแถบวัด'}
              </h2>
            </div>
          </header>

          <div className="field">
            <label htmlFor="strip-brand-name">ชื่อยี่ห้อ</label>
            <input
              id="strip-brand-name"
              className="input"
              type="text"
              maxLength={100}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="strip-brand-desc">คำอธิบาย (ไม่บังคับ)</label>
            <textarea
              id="strip-brand-desc"
              className="input"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="strip-brand-image">
              รูปแผ่นเทียบสี{needsImage ? '' : ' (เลือกใหม่เพื่อเปลี่ยนรูป)'}
            </label>
            <input
              id="strip-brand-image"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
            {previewUrl && <img className="strip-brand-preview" src={previewUrl} alt="ตัวอย่างรูปแผ่นเทียบสี" />}
          </div>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="form-actions">
            <button type="button" className="btn btn--quiet" onClick={() => dialogRef.current?.close()}>
              ยกเลิก
            </button>
            <button type="submit" className="btn btn--primary">
              {saving ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}
