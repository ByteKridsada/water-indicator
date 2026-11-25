import { useEffect, useState } from 'react';
import { fetchLineStatus } from '../api/line.js';
import { LiffLinkForm } from '../components/LiffLinkForm.jsx';
import { LiffLocationPicker } from '../components/LiffLocationPicker.jsx';
import { IconDrop } from '../components/icons.jsx';

const LIFF_ID = import.meta.env.VITE_LIFF_ID || '';
const RELOGIN_KEY = 'liff:relogin';
// Set before every liff.login() redirect for a missing login/ID token; if it is still set when
// we come back without a token, stop instead of redirecting forever.
const LOGIN_KEY = 'liff:login-attempt';

// The page is a small state machine: `view.phase` is like a Swift enum with associated values
// (.loading, .error(message), .ready(status)) and the JSX below is the switch over it.
// attempt is bumped by the retry button to rerun the boot effect.
export function LiffPage() {
  const [view, setView] = useState(() =>
    LIFF_ID ? { phase: 'loading' } : { phase: 'unconfigured' }
  );
  const [attempt, setAttempt] = useState(0);
  const [liffRef, setLiffRef] = useState(null);
  const [idToken, setIdToken] = useState('');

  // Loads status with a token; on an expired token sends the user through LINE login once.
  async function loadStatus(liff, token) {
    try {
      const status = await fetchLineStatus(token);
      sessionStorage.removeItem(RELOGIN_KEY);
      sessionStorage.removeItem(LOGIN_KEY);
      return { phase: 'ready', status };
    } catch (err) {
      if (err.code === 'LINE_TOKEN_INVALID' && !sessionStorage.getItem(RELOGIN_KEY)) {
        sessionStorage.setItem(RELOGIN_KEY, '1');
        liff.login();
        return { phase: 'loading' };
      }
      return { phase: 'error', message: err.message || 'เกิดข้อผิดพลาด' };
    }
  }

  // useEffect ≈ onAppear/.task: boots LIFF once, and again whenever `attempt` changes (retry).
  useEffect(() => {
    if (!LIFF_ID) return undefined;
    let cancelled = false;
    (async () => {
      let next;
      try {
        // Dynamic import keeps the SDK out of the main bundle used by the rest of the app.
        const { default: liff } = await import('@line/liff');
        await liff.init({ liffId: LIFF_ID });
        const token = liff.isLoggedIn() ? liff.getIDToken() : null;
        if (!token) {
          if (sessionStorage.getItem(LOGIN_KEY)) {
            next = {
              phase: 'error',
              message: 'ไม่ได้รับสิทธิ์จาก LINE (ตรวจสอบสิทธิ์ openid ของ LIFF)',
            };
          } else {
            sessionStorage.setItem(LOGIN_KEY, '1');
            liff.login();
            return;
          }
          if (!cancelled) setView(next);
          return;
        }
        next = await loadStatus(liff, token);
        if (!cancelled) {
          setLiffRef(liff);
          setIdToken(token);
        }
      } catch (err) {
        next = { phase: 'error', message: err.message || 'เปิด LIFF ไม่สำเร็จ' };
      }
      if (!cancelled) setView(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  function retry() {
    // Retry gets a fresh single login redirect for both guards.
    sessionStorage.removeItem(RELOGIN_KEY);
    sessionStorage.removeItem(LOGIN_KEY);
    setView({ phase: 'loading' });
    setAttempt((n) => n + 1);
  }

  // Called by the link form after a successful link: reload the status to pick the next screen.
  async function refreshStatus() {
    setView(await loadStatus(liffRef, idToken));
  }

  function renderBody() {
    if (view.phase === 'unconfigured') {
      return <p className="form-error">ยังไม่ได้ตั้งค่า LIFF</p>;
    }
    if (view.phase === 'loading') {
      return <p className="muted">กำลังโหลด...</p>;
    }
    if (view.phase === 'error') {
      return (
        <>
          <p className="form-error" role="alert">
            {view.message}
          </p>
          <button type="button" className="btn btn--outline" onClick={retry}>
            ลองอีกครั้ง
          </button>
        </>
      );
    }
    const { status } = view;
    if (!status.linked) {
      return <LiffLinkForm idToken={idToken} onLinked={refreshStatus} />;
    }
    if (status.user.role !== 'admin' && !status.user.team) {
      return (
        <p className="auth-note">
          บัญชีของคุณยังไม่ถูกกำหนดทีม กรุณาติดต่อผู้ดูแลระบบ แล้วเปิดหน้านี้อีกครั้ง
        </p>
      );
    }
    return (
      <LiffLocationPicker
        idToken={idToken}
        initialLocationId={status.location?.id ?? null}
        onClose={() => liffRef.closeWindow()}
      />
    );
  }

  // Equivalent centred card; AuthLayout's map art is hidden on phones anyway, so this stays simple.
  return (
    <main className="liff-page">
      <div className="liff-card">
        <div className="auth-brand">
          <span className="brand-mark" style={{ width: 52, height: 52, borderRadius: 18 }}>
            <IconDrop size={26} />
          </span>
          <div>
            <h1>เลือกจุดตรวจวัด</h1>
            <p className="muted">เชื่อมบัญชี LINE เพื่อส่งรูปเข้าระบบ</p>
          </div>
        </div>
        {renderBody()}
      </div>
    </main>
  );
}
