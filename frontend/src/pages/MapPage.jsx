import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import L from 'leaflet';
import { MapContainer, Marker, ScaleControl, TileLayer, useMap } from 'react-leaflet';
import { useLeafletContext } from '@react-leaflet/core';
import MarkerClusterGroup from 'react-leaflet-cluster';
// transition rules for cluster zoom/spiderfy animations; the cluster look itself is ours (.loc-cluster)
import 'leaflet.markercluster/dist/MarkerCluster.css';
import { listLocations } from '../api/locations.js';
import { listTeams } from '../api/teams.js';
import { listIndicatorTypes } from '../api/indicatorTypes.js';
import { fetchReadings } from '../api/readings.js';
import { useLocationImages } from '../hooks/useLocationImages.js';
import { Sparkline } from '../components/Sparkline.jsx';
import { toneClass, toneColor } from '../lib/tone.js';
import { TrendDialog } from '../components/TrendDialog.jsx';
import { IconClose, IconExpand, IconImage } from '../components/icons.jsx';
import { formatDateTime } from '../lib/format.js';

const DEFAULT_CENTER = [18.7904, 98.9847];
const RANGES = [7, 30, 90];
const PLACEHOLDER_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"></rect><path d="M3 15.5 8.5 11l4 3.5L16 11l5 4"></path><circle cx="8.5" cy="9" r="1.4"></circle></svg>';

// The image URL is a blob: object URL we created, never user-supplied text, so it is safe in the icon HTML.
function markerIcon(imageUrl, selected) {
  return L.divIcon({
    className: `loc-marker${selected ? ' loc-marker--selected' : ''}`,
    html: `<div class="loc-marker__body">${imageUrl ? `<img src="${imageUrl}" alt="" />` : PLACEHOLDER_SVG}</div>`,
    iconSize: [50, 50],
    iconAnchor: [25, 25],
  });
}

// One pin. The icon is memoised per pin so selecting a pin only swaps ITS icon: the Marker element
// stays alive, which keeps a spiderfied (fanned-out) group open instead of rebuilding the cluster.
function LocationMarker({ loc, imageUrl, selected, onSelect }) {
  const icon = useMemo(() => markerIcon(imageUrl, selected), [imageUrl, selected]);
  const markerRef = useRef(null);
  // The group is this marker's layer container. Redraw only the bubbles that contain THIS pin when
  // its selected state changes: a full refreshClusters() would also collapse an open fan.
  const { layerContainer } = useLeafletContext();
  useEffect(() => {
    if (markerRef.current) layerContainer?.refreshClusters?.(markerRef.current);
  }, [layerContainer, selected]);
  // A fresh [lat, lng] array on every render makes react-leaflet call setLatLng, which the cluster
  // group treats as "this pin moved" and answers by closing an open fan. Keep the array stable.
  const position = useMemo(() => [loc.latitude, loc.longitude], [loc.latitude, loc.longitude]);
  return (
    <Marker
      ref={markerRef}
      position={position}
      title={loc.location_name}
      icon={icon}
      zIndexOffset={selected ? 1000 : 0}
      eventHandlers={{ click: () => onSelect(loc.id) }}
    />
  );
}

// A group of nearby pins collapses into one numbered bubble; clicking it zooms in, and pins that
// share the exact same spot fan out ("spiderfy"). A bubble that hides the selected pin shows the
// same indigo ring; we read that from the pin's current icon class (setIcon keeps it up to date).
const isSelectedPin = (marker) => Boolean(marker.options.icon?.options?.className?.includes('loc-marker--selected'));

function clusterIcon(cluster) {
  const count = cluster.getChildCount();
  const hasSelected = cluster.getAllChildMarkers().some(isSelectedPin);
  const size = count < 10 ? 46 : count < 50 ? 54 : 62;
  return L.divIcon({
    className: `loc-cluster${hasSelected ? ' loc-cluster--selected' : ''}`,
    html: `<span title="${count} จุดตรวจวัด คลิกเพื่อขยาย">${count}</span>`,
    iconSize: [size, size],
  });
}

// the pins are 50px wide, so group anything closer than about one pin and a bit
const CLUSTER_RADIUS = 60;
const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function FitToLocations({ locations }) {
  const map = useMap();
  useEffect(() => {
    if (locations.length === 0) return;
    const bounds = L.latLngBounds(locations.map((loc) => [loc.latitude, loc.longitude]));
    // the detail panel is hidden until a pin is selected, so the whole map is free to fit
    map.fitBounds(bounds, { padding: [60, 60], maxZoom: 13 });
  }, [map, locations]);
  return null;
}

// On wide screens the detail panel is docked over the map's right edge (400px wide).
// When a pin is selected and sits under where the panel will be, pan the map so the pin stays visible.
const PANEL_FOOTPRINT = 400;
const PANEL_GAP = 70;
const isStackedLayout = () => window.matchMedia('(max-width: 900px)').matches; // panel sits below the map

function KeepSelectedClearOfPanel({ location }) {
  const map = useMap();
  useEffect(() => {
    if (!location || isStackedLayout()) return;
    const point = map.latLngToContainerPoint([location.latitude, location.longitude]);
    const limit = map.getSize().x - PANEL_FOOTPRINT - PANEL_GAP;
    if (point.x > limit) map.panBy([point.x - limit, 0], { animate: !prefersReducedMotion() });
  }, [map, location]);
  return null;
}

function sinceDays(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function DetailPanel({ location, imageUrl, rangeDays, index, total, typeIds, showTable, onToggleTable, onClose }) {
  const [groups, setGroups] = useState(null);
  const [expanded, setExpanded] = useState(null); // indicator type id shown in the large chart

  useEffect(() => {
    let cancelled = false;
    setGroups(null);
    setExpanded(null);
    fetchReadings(location.id, { from: sinceDays(rangeDays) })
      .then((data) => !cancelled && setGroups(data))
      .catch(() => !cancelled && setGroups([]));
    return () => {
      cancelled = true;
    };
  }, [location.id, rangeDays]);

  const newest = useMemo(() => {
    const all = (groups || []).flatMap((g) => g.series.map((p) => p.measured_at));
    return all.length ? all.reduce((a, b) => (new Date(a) > new Date(b) ? a : b)) : null;
  }, [groups]);

  return (
    <>
      <div className="detail-panel__handle" aria-hidden="true" />
      <div className="detail-head">
        {/* survey-sheet index: this point's position in the filtered list */}
        <span className="detail-code num">
          จุดที่ {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
        </span>
        <button type="button" className="round-btn" onClick={onClose} aria-label="ปิดรายละเอียด">
          <IconClose size={12} />
        </button>
      </div>

      <div className="cell-main" style={{ alignItems: 'flex-start' }}>
        <span className="thumb">{imageUrl ? <img src={imageUrl} alt="" /> : <IconImage size={22} />}</span>
        <h2 className="detail-title">{location.location_name}</h2>
      </div>

      <dl className="meta-list">
        <dt>ทีม</dt>
        <dd>{location.team ? location.team.team_name : 'ไม่มีทีม'}</dd>
        {location.meta_data_1 && (
          <>
            <dt>แหล่งน้ำ</dt>
            <dd>{location.meta_data_1}</dd>
          </>
        )}
        <dt>พิกัด</dt>
        <dd className="num">
          {location.latitude.toFixed(6)}, {location.longitude.toFixed(6)}
        </dd>
        <dt>วัดล่าสุด</dt>
        <dd className="date">{newest ? formatDateTime(newest) : '—'}</dd>
      </dl>

      <div className="section-rule">
        <span>ค่าล่าสุด</span>
        <span className="num">{rangeDays} วัน</span>
      </div>

      {groups === null ? (
        <p className="hint">กำลังโหลดค่าตัวชี้วัด...</p>
      ) : groups.length === 0 ? (
        <p className="hint">ยังไม่มีค่าตัวชี้วัดในช่วง {rangeDays} วันที่ผ่านมา</p>
      ) : (
        <div className="tiles">
          {groups.map((g) => {
            const latest = g.series[g.series.length - 1];
            return (
              <div className={`tile ${toneClass(g.indicator_type.id, typeIds)}`} key={g.indicator_type.id}>
                <div className="tile__top">
                  <div className="tile__label">{g.indicator_type.name}</div>
                  <button
                    type="button"
                    className="tile__expand"
                    onClick={() => setExpanded(g.indicator_type.id)}
                    aria-label={`ขยายกราฟ ${g.indicator_type.name}`}
                    title="ขยายกราฟ"
                  >
                    <IconExpand size={15} />
                  </button>
                </div>
                <div className="tile__value num">
                  {latest.value}
                  {g.indicator_type.unit && <span className="tile__unit">{g.indicator_type.unit}</span>}
                </div>
                <div className="tile__date">{formatDateTime(latest.measured_at)}</div>
                <Sparkline
                  series={g.series}
                  unit={g.indicator_type.unit || ''}
                  width={150}
                  color={toneColor(g.indicator_type.id, typeIds)}
                />
              </div>
            );
          })}
        </div>
      )}

      {groups?.map(
        (g) =>
          g.indicator_type.id === expanded && (
            <TrendDialog
              key={g.indicator_type.id}
              group={g}
              rangeDays={rangeDays}
              color={toneColor(g.indicator_type.id, typeIds)}
              onClose={() => setExpanded(null)}
            />
          )
      )}

      <div className="detail-actions">
        <button type="button" className="btn btn--outline" onClick={onToggleTable} disabled={!groups || groups.length === 0}>
          {showTable ? 'ซ่อนตาราง' : 'ดูเป็นตาราง'}
        </button>
        <Link to={`/locations/${location.id}/edit`} className="btn btn--primary">
          แก้ไขจุดนี้
        </Link>
      </div>
    </>
  );
}

function HistoryTable({ location, rangeDays, onLoaded }) {
  const [rows, setRows] = useState(null);

  // tell the parent once the rows are on screen, so it can scroll to the full-height table
  useEffect(() => {
    if (rows !== null) onLoaded?.();
  }, [rows, onLoaded]);

  useEffect(() => {
    fetchReadings(location.id, { from: sinceDays(rangeDays) })
      .then((groups) =>
        setRows(
          groups
            .flatMap((g) => g.series.map((p) => ({ ...p, type: g.indicator_type })))
            .sort((a, b) => new Date(b.measured_at) - new Date(a.measured_at))
        )
      )
      .catch(() => setRows([]));
  }, [location.id, rangeDays]);

  return (
    <section className="card" aria-label="ข้อมูลย้อนหลัง">
      <h2 className="card-title">
        ข้อมูลย้อนหลัง — {location.location_name} ({rangeDays} วัน)
      </h2>
      {rows === null ? (
        <p className="hint">กำลังโหลด...</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>วันเวลาที่วัด</th>
                <th>ตัวชี้วัด</th>
                <th>ค่า</th>
                <th>ที่มา</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.type.id}-${r.measured_at}-${i}`}>
                  <td>{formatDateTime(r.measured_at)}</td>
                  <td>{r.type.name}</td>
                  <td className="num">
                    {r.value}
                    {r.type.unit ? ` ${r.type.unit}` : ''}
                  </td>
                  <td>{r.source === 'ai' ? 'แปลผลจากรูป' : 'บันทึกด้วยมือ'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function MapPage() {
  const [locations, setLocations] = useState([]);
  const [teams, setTeams] = useState([]);
  // all indicator type ids, so each indicator keeps one colour on every location
  const [typeIds, setTypeIds] = useState([]);
  const [teamId, setTeamId] = useState('');
  const [metaFilter, setMetaFilter] = useState('');
  const [rangeDays, setRangeDays] = useState(7);
  const [selectedId, setSelectedId] = useState(null);
  const [showTable, setShowTable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setLoading(true);
    listLocations({ teamId: teamId || undefined, limit: 100 })
      .then((res) => setLocations(res.data))
      .catch((err) => setError(err.message || 'โหลดข้อมูลไม่สำเร็จ'))
      .finally(() => setLoading(false));
  }, [teamId]);

  useEffect(() => {
    listTeams().then(setTeams).catch(() => setTeams([]));
    listIndicatorTypes()
      .then((types) => setTypeIds(types.map((t) => t.id)))
      .catch(() => setTypeIds([]));
  }, []);

  const metaOptions = useMemo(
    () => [...new Set(locations.map((l) => l.meta_data_1).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th')),
    [locations]
  );
  const visible = useMemo(
    () => (metaFilter ? locations.filter((l) => l.meta_data_1 === metaFilter) : locations),
    [locations, metaFilter]
  );
  const selected = visible.find((l) => l.id === selectedId) || null;
  const imageUrls = useLocationImages(locations);

  // Scroll the page to what the user just asked for. Deferred to an effect because the element
  // only exists after the render that shows it.
  const panelRef = useRef(null);
  const tableRef = useRef(null);
  const scrollBehavior = () => (prefersReducedMotion() ? 'auto' : 'smooth');
  useEffect(() => {
    // narrow screens stack the panel under the map, where it would appear off-screen
    if (selectedId && isStackedLayout()) panelRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }, [selectedId]);
  // "view as table": scroll once now, and once more when the rows have loaded. While it still says
  // "loading" the table is short, so the page can't scroll far enough to put its top in view.
  // The second scroll only happens for the first load after opening, so switching the date range
  // with the table open doesn't yank the page back down.
  const scrollTableAfterLoad = useRef(false);
  const scrollToTable = () => tableRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  useEffect(() => {
    scrollTableAfterLoad.current = showTable;
    if (showTable) scrollToTable();
  }, [showTable]);
  const handleTableLoaded = useCallback(() => {
    if (!scrollTableAfterLoad.current) return;
    scrollTableAfterLoad.current = false;
    tableRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }, []);

  function select(id) {
    setSelectedId(id);
    setShowTable(false);
  }

  return (
    <div className="page page--map">
      <div className="map-toolbar">
        <div>
          <p className="page-kicker">
            <b>01</b> ข้อมูล · แผนที่
          </p>
          <h1 className="page-title">แผนที่จุดตรวจวัด</h1>
        </div>
        <div className="filter-bar">
          <div className="field">
            <span className="field-label" id="range-label">ช่วงเวลา</span>
            <div className="seg" role="group" aria-labelledby="range-label">
              {RANGES.map((days) => (
                <button key={days} type="button" aria-pressed={rangeDays === days} onClick={() => setRangeDays(days)}>
                  {days} วัน
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label htmlFor="map-team">ทีม</label>
            <select id="map-team" className="select select--pill" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              <option value="">ทุกทีม</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.team_name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="map-meta">ประเภทแหล่งน้ำ</label>
            <select id="map-meta" className="select select--pill" value={metaFilter} onChange={(e) => setMetaFilter(e.target.value)}>
              <option value="">ทุกประเภท</option>
              {metaOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && <p className="form-error">{error}</p>}

      <section className="map-card" aria-label="แผนที่">
        <MapContainer center={DEFAULT_CENTER} zoom={10}>
          <ScaleControl position="bottomleft" imperial={false} />
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <FitToLocations locations={visible} />
          <KeepSelectedClearOfPanel location={selected} />
          <MarkerClusterGroup
            iconCreateFunction={clusterIcon}
            maxClusterRadius={CLUSTER_RADIUS}
            showCoverageOnHover={false}
            chunkedLoading
            animate={!prefersReducedMotion()}
          >
            {visible.map((loc) => (
              <LocationMarker
                key={loc.id}
                loc={loc}
                imageUrl={imageUrls[loc.id]}
                selected={loc.id === selectedId}
                onSelect={select}
              />
            ))}
          </MarkerClusterGroup>
        </MapContainer>
        {!loading && visible.length === 0 && <div className="map-empty">ไม่มีจุดตรวจวัดตามตัวกรองนี้</div>}

        {/* survey-sheet stamp: what the map is showing right now */}
        <div className="map-stamp" aria-live="polite">
          <div>
            <span className="map-stamp__value num">{visible.length}</span>
            <span className="map-stamp__label">จุดตรวจวัด</span>
          </div>
          <div>
            <span className="map-stamp__value num">{new Set(visible.map((l) => l.team?.id).filter(Boolean)).size}</span>
            <span className="map-stamp__label">ทีม</span>
          </div>
          <div>
            <span className="map-stamp__value num">{rangeDays}</span>
            <span className="map-stamp__label">วันล่าสุด</span>
          </div>
        </div>

        {/* no pin selected -> no panel at all, so the map gets the whole card */}
        {selected && (
          <aside ref={panelRef} className="detail-panel" aria-label="รายละเอียดจุดตรวจวัด">
            <DetailPanel
              location={selected}
              imageUrl={imageUrls[selected.id]}
              rangeDays={rangeDays}
              typeIds={typeIds}
              index={visible.indexOf(selected)}
              total={visible.length}
              showTable={showTable}
              onToggleTable={() => setShowTable((v) => !v)}
              onClose={() => select(null)}
            />
          </aside>
        )}
      </section>

      {selected && showTable && (
        <div ref={tableRef} className="history-anchor">
          <HistoryTable location={selected} rangeDays={rangeDays} onLoaded={handleTableLoaded} />
        </div>
      )}
    </div>
  );
}
