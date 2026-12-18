import { IconDrop } from './icons.jsx';

// Contour rings around a few "peaks", drawn as closed wobbly loops (a topographic survey sheet).
function contour(cx, cy, r, wobble, seed) {
  const steps = 48;
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const k = 1 + wobble * Math.sin(a * 3 + seed) + wobble * 0.5 * Math.cos(a * 5 + seed * 2);
    pts.push(`${(cx + Math.cos(a) * r * k).toFixed(1)},${(cy + Math.sin(a) * r * 0.78 * k).toFixed(1)}`);
  }
  return `M${pts.join('L')}Z`;
}

const PEAKS = [
  { x: 150, y: 210, rings: 7, seed: 1 },
  { x: 520, y: 640, rings: 8, seed: 2.4 },
  { x: 560, y: 120, rings: 4, seed: 4.1 },
];

function MapArt() {
  return (
    <svg viewBox="0 0 640 860" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="640" height="860" fill="#2b2d52" />
      {/* survey grid with coordinate ticks */}
      <g stroke="#363968" strokeWidth="1">
        {[80, 240, 400, 560].map((x) => (
          <path key={`v${x}`} d={`M${x} 0V860`} />
        ))}
        {[110, 290, 470, 650, 830].map((y) => (
          <path key={`h${y}`} d={`M0 ${y}H640`} />
        ))}
      </g>
      <g fill="#8487bd" fontFamily="IBM Plex Mono, monospace" fontSize="11">
        <text x="86" y="104">98°55′E</text>
        <text x="246" y="104">99°00′E</text>
        <text x="406" y="104">99°05′E</text>
        <text x="8" y="284">18°50′N</text>
        <text x="8" y="464">18°45′N</text>
        <text x="8" y="644">18°40′N</text>
      </g>
      {/* contour lines */}
      <g fill="none" stroke="#8a83ff" strokeWidth="1.1">
        {PEAKS.flatMap((p) =>
          Array.from({ length: p.rings }, (_, i) => (
            <path key={`${p.x}-${i}`} d={contour(p.x, p.y, 26 + i * 24, 0.09, p.seed + i * 0.35)} opacity={0.75 - i * 0.07} />
          ))
        )}
      </g>
      {/* the river */}
      <path
        d="M-20 60 C 150 170, 250 330, 360 400 C 470 470, 520 560, 470 870"
        stroke="#4fb0f5"
        strokeWidth="5"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M-20 60 C 150 170, 250 330, 360 400 C 470 470, 520 560, 470 870"
        stroke="#2b2d52"
        strokeWidth="1.4"
        fill="none"
        strokeDasharray="2 9"
      />
      {/* survey points: diamonds, one selected */}
      {[
        [300, 352],
        [452, 520],
        [205, 262],
      ].map(([x, y]) => (
        <g key={`${x}`} transform={`translate(${x} ${y}) rotate(45)`}>
          <rect x="-11" y="-11" width="22" height="22" fill="#2b2d52" stroke="#ffffff" strokeWidth="2" />
          <rect x="-4" y="-4" width="8" height="8" fill="#4fb0f5" />
        </g>
      ))}
      <circle cx="360" cy="402" r="26" fill="none" stroke="#a29dff" strokeWidth="2" opacity=".55" />
      <g transform="translate(360 402) rotate(45)">
        <rect x="-12" y="-12" width="24" height="24" fill="#5f56f5" stroke="#ffffff" strokeWidth="2" />
      </g>
      <g fontFamily="IBM Plex Mono, monospace" fontSize="11" fill="#ffffff">
        <rect x="380" y="380" width="30" height="18" fill="#2b2d52" stroke="#ffffff" />
        <text x="388" y="393">03</text>
      </g>
    </svg>
  );
}

export function AuthLayout({ title, subtitle, children }) {
  return (
    <div className="auth-page">
      <section className="auth-art" aria-hidden="true">
        <MapArt />
        <div className="auth-art__caption">
          <span className="auth-art__code">SHEET 01 · WATER QUALITY SURVEY</span>
          <h2>แผนที่แสดงผลเชิงพื้นที่</h2>
          <p>จัดการข้อมูลจุดตรวจวัด และดูค่าตัวชี้วัดคุณภาพน้ำของทุกจุดบนแผนที่เดียว</p>
        </div>
      </section>
      <main className="auth-main">
        <div className="auth-form">
          <div className="auth-brand">
            <span className="brand-mark" style={{ width: 44, height: 44 }}>
              <IconDrop size={22} />
            </span>
            <div>
              <h1>{title}</h1>
              <p className="muted">{subtitle}</p>
            </div>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
