import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { displayName } from '../lib/format.js';
import { IconDrop, IconImage, IconList, IconLogout, IconMap, IconUsers } from './icons.jsx';
import { UserAvatar } from './UserAvatar.jsx';

// One sidebar entry. The two-digit code is the "survey sheet" index shown before the label.
function NavItem({ to, end, code, icon, children }) {
  return (
    <NavLink to={to} end={end} className="side-link">
      <span className="side-link__code" aria-hidden="true">
        {code}
      </span>
      {icon}
      <span className="side-link__label">{children}</span>
    </NavLink>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === 'admin';

  function handleLogout() {
    logout();
    navigate('/login');
  }

  return (
    <div className="app-shell">
      <aside className="side">
        <div className="side-brand">
          <span className="brand-mark">
            <IconDrop size={18} />
          </span>
          <span className="side-brand__text">
            ระบบคุณภาพน้ำ
            <small>WATER QUALITY</small>
          </span>
        </div>

        <nav className="side-nav" aria-label="เมนูหลัก">
          <div className="side-group">ข้อมูล</div>
          <NavItem to="/map" code="01" icon={<IconMap />}>
            แผนที่
          </NavItem>
          <NavItem to="/" end code="02" icon={<IconList />}>
            จุดตรวจวัด
          </NavItem>
          {isAdmin && (
            <>
              <div className="side-group">ผู้ดูแลระบบ</div>
              <NavItem to="/admin/users" code="03" icon={<IconUsers />}>
                จัดการทีม
              </NavItem>
              <NavItem to="/admin/strip-brands" code="04" icon={<IconImage />}>
                ยี่ห้อแถบวัด
              </NavItem>
            </>
          )}
        </nav>

        <div className="side-user">
          <UserAvatar as={NavLink} to="/profile" user={user} aria-label="ข้อมูลบัญชี" />
          <div className="side-user__text">
            <NavLink to="/profile" className="side-user__name" title={user?.email}>
              {displayName(user)}
            </NavLink>
            {user?.team ? (
              <span className="side-user__team">{user.team.team_name}</span>
            ) : isAdmin ? (
              <span className="side-user__team">ผู้ดูแลระบบ</span>
            ) : (
              <span className="side-user__team side-user__team--none">ยังไม่มีทีม</span>
            )}
          </div>
          <button type="button" className="side-logout" onClick={handleLogout} aria-label="ออกจากระบบ" title="ออกจากระบบ">
            <IconLogout />
          </button>
        </div>
      </aside>

      <main className="app-main">
        <Outlet />
      </main>
    </div>
  );
}
