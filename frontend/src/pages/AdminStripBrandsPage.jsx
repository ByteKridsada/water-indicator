import { useEffect, useState } from 'react';
import {
  deleteStripBrand,
  fetchStripBrandChartUrl,
  listStripBrands,
  setDefaultStripBrand,
} from '../api/stripBrands.js';
import { StripBrandDialog } from '../components/StripBrandDialog.jsx';
import { IconPlus } from '../components/icons.jsx';

// One brand card. The chart is a protected image, so it is fetched as a blob; the object URL
// is revoked when the card unmounts or the chart changes (chart_image_url carries ?v=).
function StripBrandCard({ brand, onEdit, onDelete, onMakeDefault }) {
  const [src, setSrc] = useState(null);

  useEffect(() => {
    if (!brand.chart_image_url) {
      setSrc(null);
      return undefined;
    }
    let cancelled = false;
    let url = null;
    fetchStripBrandChartUrl(brand.chart_image_url)
      .then((u) => {
        if (cancelled) URL.revokeObjectURL(u);
        else {
          url = u;
          setSrc(u);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [brand.chart_image_url]);

  return (
    <li className="card strip-brand-card">
      <div className="strip-brand-card__thumb">
        {brand.chart_image_url ? (
          src && <img src={src} alt={`แผ่นเทียบสี ${brand.name}`} />
        ) : (
          <span className="pill pill--neutral">ยังไม่มีแผ่นเทียบสี</span>
        )}
      </div>
      <h2 className="card-title">
        {brand.name}{' '}
        {brand.is_default && <span className="pill pill--neutral">ค่าเริ่มต้น</span>}
      </h2>
      {brand.description && <p className="muted">{brand.description}</p>}
      <div className="form-actions">
        <button type="button" className="btn btn--outline btn--small" onClick={() => onEdit(brand)}>
          แก้ไข
        </button>
        {!brand.is_default && (
          <button type="button" className="btn btn--outline btn--small" onClick={() => onMakeDefault(brand)}>
            ตั้งเป็นค่าเริ่มต้น
          </button>
        )}
        {/* the server refuses to delete the default brand, so hide the button instead of offering a failing action */}
        {!brand.is_default && (
          <button type="button" className="btn btn--outline btn--small" onClick={() => onDelete(brand)}>
            ลบ
          </button>
        )}
      </div>
    </li>
  );
}

export function AdminStripBrandsPage() {
  const [brands, setBrands] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // dialog state ≈ `.sheet(item:)`: undefined = closed, null = add, a brand = edit
  const [dialogBrand, setDialogBrand] = useState(undefined);

  async function load() {
    setLoading(true);
    setError('');
    try {
      setBrands(await listStripBrands());
    } catch (err) {
      setError(err.message || 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  // upsert, because the dialog reports each step (created, renamed, chart uploaded)
  function handleSaved(saved) {
    // keep the list sorted by name like the server (ORDER BY lower(name))
    setBrands((prev) =>
      (prev.some((b) => b.id === saved.id) ? prev.map((b) => (b.id === saved.id ? saved : b)) : [...prev, saved]).sort(
        (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      )
    );
  }

  async function handleMakeDefault(brand) {
    setError('');
    try {
      await setDefaultStripBrand(brand.id);
      // only one brand is the default, so move the flag locally
      setBrands((prev) => prev.map((b) => ({ ...b, is_default: b.id === brand.id })));
    } catch (err) {
      setError(err.message || 'ตั้งค่าเริ่มต้นไม่สำเร็จ');
    }
  }

  async function handleDelete(brand) {
    if (!window.confirm(`ลบยี่ห้อ "${brand.name}" และรูปแผ่นเทียบสี?`)) return;
    try {
      await deleteStripBrand(brand.id);
      setBrands((prev) => prev.filter((b) => b.id !== brand.id));
    } catch (err) {
      setError(err.message || 'ลบยี่ห้อไม่สำเร็จ');
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="page-kicker">
            <b>04</b> ผู้ดูแลระบบ · แผ่นเทียบสี
          </p>
          <h1 className="page-title">ยี่ห้อแถบวัด</h1>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => setDialogBrand(null)}>
          <IconPlus />
          เพิ่มยี่ห้อ
        </button>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="muted">กำลังโหลด...</p>
      ) : brands.length === 0 ? (
        error ? null : (
        <div className="empty-state">ยังไม่มียี่ห้อแถบวัด เพิ่มยี่ห้อแรกพร้อมรูปแผ่นเทียบสี</div>
        )
      ) : (
        <ul className="strip-brand-grid">
          {brands.map((b) => (
            <StripBrandCard
              key={b.id}
              brand={b}
              onEdit={setDialogBrand}
              onDelete={handleDelete}
              onMakeDefault={handleMakeDefault}
            />
          ))}
        </ul>
      )}

      {dialogBrand !== undefined && (
        <StripBrandDialog brand={dialogBrand} onClose={() => setDialogBrand(undefined)} onSaved={handleSaved} />
      )}
    </div>
  );
}
