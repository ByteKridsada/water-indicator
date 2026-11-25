import { useEffect, useRef, useState } from 'react';
import { chooseLineLocation, listLineLocations } from '../api/line.js';

const DEBOUNCE_MS = 300;

// Search box + tappable list. The search is debounced, and a request counter makes sure a slow
// older response can never overwrite a newer one (like cancelling a stale URLSession task).
export function LiffLocationPicker({ idToken, initialLocationId, onClose }) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [locations, setLocations] = useState([]);
  const [currentId, setCurrentId] = useState(initialLocationId ?? null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [chosen, setChosen] = useState(null);
  const latestRequest = useRef(0);

  // Debounce: only copy the typed text into `debounced` after the user pauses.
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // useEffect ≈ onAppear / onChange(of:) — reruns whenever `debounced` changes.
  useEffect(() => {
    const requestId = ++latestRequest.current;
    listLineLocations(idToken, debounced)
      .then((result) => {
        if (requestId !== latestRequest.current) return;
        setLocations(result.locations);
        setCurrentId(result.currentLocationId);
        setError('');
        setLoading(false);
      })
      .catch((err) => {
        if (requestId !== latestRequest.current) return;
        setError(err.message || 'โหลดรายการจุดตรวจวัดไม่สำเร็จ');
        setLoading(false);
      });
  }, [idToken, debounced]);

  async function choose(location) {
    setError('');
    setSavingId(location.id);
    try {
      const saved = await chooseLineLocation(idToken, location.id);
      setChosen(saved);
    } catch (err) {
      setError(err.message || 'เลือกจุดตรวจวัดไม่สำเร็จ');
    } finally {
      setSavingId(null);
    }
  }

  if (chosen) {
    return (
      <div className="liff-done">
        <p className="liff-done__text">
          เลือก <strong>{chosen.location_name}</strong> แล้ว กลับไปที่แชตแล้วส่งรูปได้เลย
        </p>
        <button type="button" className="btn btn--primary" style={{ height: 52 }} onClick={onClose}>
          ปิดหน้านี้
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="field">
        <label htmlFor="liff-search">ค้นหาจุดตรวจวัด</label>
        <input
          id="liff-search"
          className="input"
          type="search"
          placeholder="พิมพ์ชื่อจุดตรวจวัด"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p className="muted">กำลังโหลด...</p>
      ) : locations.length === 0 ? (
        <p className="muted">ไม่พบจุดตรวจวัด</p>
      ) : (
        <ul className="liff-list" aria-label="รายการจุดตรวจวัด">
          {locations.map((location) => {
            const isCurrent = location.id === currentId;
            return (
              <li key={location.id}>
                <button
                  type="button"
                  className={`liff-option ${isCurrent ? 'liff-option--current' : ''}`}
                  disabled={savingId !== null}
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => choose(location)}
                >
                  <span className="liff-option__name">{location.location_name}</span>
                  {isCurrent && <span className="pill pill--indigo">ที่เลือกอยู่</span>}
                  {savingId === location.id && <span className="muted">กำลังบันทึก...</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
