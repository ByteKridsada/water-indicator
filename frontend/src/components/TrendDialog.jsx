import { useEffect, useMemo, useRef } from 'react';
import { TrendChart } from './TrendChart.jsx';
import { IconClose } from './icons.jsx';
import { formatDate } from '../lib/format.js';

// Full-size chart for one indicator. Same native <dialog> + showModal pattern as AiResultDialog.
export function TrendDialog({ group, rangeDays, color, onClose }) {
  const dialogRef = useRef(null);
  const { indicator_type: type, series } = group;
  const unit = type.unit || '';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const stats = useMemo(() => {
    const values = series.map((p) => p.value);
    const sum = values.reduce((a, b) => a + b, 0);
    return [
      ['ล่าสุด', values[values.length - 1]],
      ['ต่ำสุด', Math.min(...values)],
      ['สูงสุด', Math.max(...values)],
      ['เฉลี่ย', Number((sum / values.length).toFixed(3))],
      ['จำนวนค่า', values.length],
    ];
  }, [series]);

  return (
    <dialog
      ref={dialogRef}
      className="dialog dialog--result"
      aria-labelledby="trend-title"
      onClose={onClose}
      onClick={(e) => e.target === dialogRef.current && dialogRef.current.close()}
    >
      <div className="ai-sheet">
        <header className="ai-sheet__head">
          <div>
            <h2 className="dialog__title" id="trend-title">
              {type.name}
              {unit && <span className="trend__unit"> ({unit})</span>}
            </h2>
            <p className="ai-sheet__meta">
              <span>
                {formatDate(series[0].measured_at)} – {formatDate(series[series.length - 1].measured_at)}
              </span>
              <span>ช่วง {rangeDays} วันที่ผ่านมา</span>
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={() => dialogRef.current?.close()} aria-label="ปิด">
            <IconClose size={18} />
          </button>
        </header>
        <div className="ai-sheet__body ai-sheet__body--flow">
          {series.length < 2 ? (
            <p className="hint">ต้องมีอย่างน้อย 2 ค่าจึงจะแสดงกราฟ</p>
          ) : (
            <TrendChart series={series} unit={unit} color={color} />
          )}
          <dl className="trend-stats">
            {stats.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="num">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </dialog>
  );
}
