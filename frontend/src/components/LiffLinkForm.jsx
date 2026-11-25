import { useState } from 'react';
import { register } from '../api/auth.js';
import { linkLine } from '../api/line.js';

// Two tabs share one submit: "register" creates the account first (its JWT is ignored,
// the LIFF page never logs into the web app), then both paths call linkLine.
// useState here ≈ @State vars inside a SwiftUI View; `mode` is like a segmented-control selection.
export function LiffLinkForm({ idToken, onLinked }) {
  const [mode, setMode] = useState('login');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const isRegister = mode === 'register';

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (isRegister) {
        await register({ email, password, first_name: firstName, last_name: lastName });
      }
      await linkLine(idToken, { email, password });
      await onLinked();
    } catch (err) {
      setError(err.message || (isRegister ? 'สมัครสมาชิกไม่สำเร็จ' : 'เชื่อมบัญชีไม่สำเร็จ'));
    } finally {
      setSubmitting(false);
    }
  }

  function switchMode(next) {
    setMode(next);
    setError('');
  }

  return (
    <>
      <div className="tabs liff-tabs" role="tablist" aria-label="เลือกวิธีเชื่อมบัญชี">
        {[
          ['login', 'เข้าสู่ระบบ'],
          ['register', 'สมัครสมาชิก'],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mode === key}
            className={`tab ${mode === key ? 'active' : ''}`}
            onClick={() => switchMode(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <form className="auth-fields" onSubmit={handleSubmit}>
        {isRegister && (
          <div className="grid-2">
            <div className="field">
              <label htmlFor="liff-first">ชื่อ</label>
              <input
                id="liff-first"
                className="input"
                type="text"
                autoComplete="given-name"
                maxLength={100}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="liff-last">นามสกุล</label>
              <input
                id="liff-last"
                className="input"
                type="text"
                autoComplete="family-name"
                maxLength={100}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                required
              />
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor="liff-email">อีเมล</label>
          <input
            id="liff-email"
            className="input"
            type="email"
            placeholder="name@example.com"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="liff-password">
            {isRegister ? 'รหัสผ่าน (อย่างน้อย 8 ตัวอักษร)' : 'รหัสผ่าน'}
          </label>
          <input
            id="liff-password"
            className="input"
            type="password"
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={isRegister ? 8 : undefined}
          />
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={submitting} style={{ height: 52 }}>
          {submitting ? 'กำลังดำเนินการ...' : isRegister ? 'สมัครและเชื่อมบัญชี LINE' : 'เชื่อมบัญชี LINE'}
        </button>
      </form>
      {isRegister && (
        <p className="auth-note">
          บัญชีใหม่จะยังไม่มีทีม แอดมินจะเป็นผู้กำหนดทีมให้ จากนั้นจึงเปิดหน้านี้อีกครั้งเพื่อเลือกจุดตรวจวัด
        </p>
      )}
    </>
  );
}
