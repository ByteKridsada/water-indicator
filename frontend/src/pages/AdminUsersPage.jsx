import { useEffect, useState } from 'react';
import { listAllUsers } from '../api/users.js';
import { listTeams } from '../api/teams.js';
import { listStripBrands } from '../api/stripBrands.js';
import { IconPlus, IconUserPlus } from '../components/icons.jsx';
import { displayName, formatDate } from '../lib/format.js';
import { UserAvatar } from '../components/UserAvatar.jsx';
import { TeamDialog } from '../components/TeamDialog.jsx';
import { UserEditDialog } from '../components/UserEditDialog.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { groupUsersByTeam } from '../lib/groupUsers.js';
import { toneClass } from '../lib/tone.js';

const ROLE_LABELS = { member: 'สมาชิก', admin: 'ผู้ดูแลระบบ' };

export function AdminUsersPage() {
  const { user: currentUser, refresh } = useAuth();
  const [users, setUsers] = useState([]);
  const [teams, setTeams] = useState([]);
  const [brands, setBrands] = useState([]); // strip brands a team can choose from
  const teamIds = teams.map((t) => t.id); // ranks teams for their chip colour (lib/tone.js)
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  // team dialog state ≈ `.sheet(item:)`: undefined = closed, null = add, a team = edit
  const [dialogTeam, setDialogTeam] = useState(undefined);
  // The selected row ≈ `@State var selectedUserID: UUID?` driving `.sheet(item:)` in SwiftUI:
  // non-null shows the dialog, null dismisses it. Only the id is stored, and the user is
  // looked up from `users` on every render so the dialog always sees current data.
  const [editingUserId, setEditingUserId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [allUsers, teamsRes, brandsRes] = await Promise.all([
        listAllUsers({ unassigned: unassignedOnly ? true : undefined }),
        listTeams(),
        listStripBrands(),
      ]);
      setUsers(allUsers);
      setTeams(teamsRes);
      setBrands(brandsRes);
    } catch (err) {
      setError(err.message || 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unassignedOnly]);

  const unassignedCount = users.filter((u) => !u.team && u.role !== 'admin').length;

  // With the unassigned filter on, only show groups that have someone in them
  // (otherwise every team would show up as an empty section).
  const groups = groupUsersByTeam(users, teams).filter((g) => !unassignedOnly || g.users.length > 0);
  const editingUser = editingUserId ? users.find((u) => u.id === editingUserId) : null;

  // PATCH /users/:id doesn't return created_at, so merge onto the existing row to keep it
  function handleUserSaved(updated) {
    // An admin editing their own account changes what the session knows about them (name, role),
    // so reload it from /auth/me; otherwise the header stays stale and a self-demotion keeps the admin UI.
    if (updated.id === currentUser?.id) refresh().catch(() => {});
    const previous = users.find((u) => u.id === updated.id);
    setUsers((prev) => prev.map((u) => (u.id === updated.id ? { ...u, ...updated } : u)));
    // keep the team chips' member counts in step when someone moves team
    const oldTeamId = previous?.team?.id ?? null;
    const newTeamId = updated.team?.id ?? null;
    if (oldTeamId !== newTeamId) {
      setTeams((prev) =>
        prev.map((t) => {
          if (t.id === oldTeamId) return { ...t, member_count: Math.max(0, t.member_count - 1) };
          if (t.id === newTeamId) return { ...t, member_count: t.member_count + 1 };
          return t;
        })
      );
    }
  }

  function handleRowKeyDown(e, userId) {
    // role="button" doesn't get a native button's keyboard behaviour, so add Enter and Space
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setEditingUserId(userId);
    }
  }

  // The dialog reports a saved team; its list row has no member/location counts for a new team yet.
  // Reload the list so the counts, the sort order and the grouped users below all stay in step.
  function handleTeamSaved() {
    load();
  }

  function handleTeamKeyDown(e, team) {
    // role="button" doesn't get a native button's keyboard behaviour, so add Enter and Space
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setDialogTeam(team);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="page-kicker">
            <b>03</b> ผู้ดูแลระบบ · ทีมและผู้ใช้
          </p>
          <h1 className="page-title">จัดการทีมผู้ใช้งาน</h1>
          <p className="page-sub">กำหนดทีมให้สมาชิกที่สมัครเข้ามา สมาชิกที่ยังไม่มีทีมจะแก้ไขจุดตรวจวัดใดไม่ได้</p>
        </div>
      </div>

      {!unassignedOnly && unassignedCount > 0 && (
        <div className="banner" role="status">
          <span className="banner__icon">
            <IconUserPlus size={20} />
          </span>
          <div className="banner__text">
            <div className="banner__title">มีสมาชิก {unassignedCount} คนที่ยังไม่ถูกกำหนดทีม</div>
            <div>คลิกที่รายชื่อในรายการด้านล่างเพื่อกำหนดทีมให้แต่ละคน</div>
          </div>
          <button type="button" className="btn btn--accent btn--small" onClick={() => setUnassignedOnly(true)}>
            ดูเฉพาะคนที่ยังไม่มีทีม
          </button>
        </div>
      )}

      <div className="section-head">
        <h2 className="card-title" id="teams-title">
          ทีม
        </h2>
        <button type="button" className="btn btn--outline btn--small" onClick={() => setDialogTeam(null)}>
          <IconPlus size={16} />
          เพิ่มทีม
        </button>
      </div>

      <section className="list-card" aria-labelledby="teams-title">
        {loading ? (
          <p className="empty-state">กำลังโหลด...</p>
        ) : teams.length === 0 ? (
          <p className="empty-state">ยังไม่มีทีม กด "เพิ่มทีม" เพื่อสร้างทีมแรก</p>
        ) : (
          <>
            <div className="list-row list-row--head teams-row">
              <span>ทีม</span>
              <span>สมาชิก</span>
              <span>จุดตรวจวัด</span>
              <span>ยี่ห้อแถบวัด</span>
              <span>สร้างเมื่อ</span>
            </div>
            {teams.map((t) => {
              const brand = brands.find((b) => b.id === t.effective_strip_brand_id);
              return (
                <div
                  key={t.id}
                  className="list-row teams-row users-row--clickable"
                  role="button"
                  tabIndex={0}
                  aria-haspopup="dialog"
                  aria-label={`แก้ไขข้อมูลทีม ${t.team_name}`}
                  onClick={() => setDialogTeam(t)}
                  onKeyDown={(e) => handleTeamKeyDown(e, t)}
                >
                  <div className={`cell-main team-name ${toneClass(t.id, teamIds)}`}>
                    <span className="team-name__dot" aria-hidden="true" />
                    <span className="cell-title">{t.team_name}</span>
                  </div>
                  <span>{t.member_count} คน</span>
                  <span>{t.location_count} จุด</span>
                  <span className="cell-brand">
                    {brand ? (
                      <>
                        <span className="cell-title cell-title--plain">{brand.name}</span>
                        {!t.strip_brand_id && <span className="pill pill--neutral">ค่าเริ่มต้น</span>}
                      </>
                    ) : (
                      <span className="cell-sub">ยังไม่ได้ตั้งยี่ห้อ</span>
                    )}
                  </span>
                  <span className="cell-sub">{t.created_at ? formatDate(t.created_at) : '—'}</span>
                </div>
              );
            })}
          </>
        )}
      </section>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h2 className="card-title">ผู้ใช้งาน</h2>
        <label className="checkbox">
          <input type="checkbox" checked={unassignedOnly} onChange={(e) => setUnassignedOnly(e.target.checked)} />
          แสดงเฉพาะคนที่ยังไม่มีทีม
        </label>
      </div>

      {error && <p className="form-error">{error}</p>}

      <section className="list-card" aria-label="รายชื่อผู้ใช้งาน">
        {loading ? (
          <p className="empty-state">กำลังโหลด...</p>
        ) : users.length === 0 ? (
          <p className="empty-state">ไม่มีผู้ใช้ตามเงื่อนไขนี้</p>
        ) : (
          <>
            <div className="list-row list-row--head users-row">
              <span>ผู้ใช้งาน</span>
              <span>บทบาท</span>
              <span>สมัครเมื่อ</span>
              <span>สถานะบัญชี</span>
            </div>
            {groups.map((group) => {
              const headingId = `users-group-${group.key}`;
              return (
                <section key={group.key} className="users-group" aria-labelledby={headingId}>
                  <h3 className="users-group__head" id={headingId}>
                    <span>{group.team ? group.team.team_name : 'ไม่มีทีม'}</span>
                    <span className="users-group__count">{group.users.length} คน</span>
                  </h3>
                  {group.users.length === 0 ? (
                    <p className="users-group__empty">ยังไม่มีสมาชิกในทีมนี้</p>
                  ) : (
                    group.users.map((u) => (
                      <div
                        key={u.id}
                        className="list-row users-row users-row--clickable"
                        role="button"
                        tabIndex={0}
                        aria-haspopup="dialog"
                        aria-label={`แก้ไขข้อมูล ${displayName(u)}`}
                        onClick={() => setEditingUserId(u.id)}
                        onKeyDown={(e) => handleRowKeyDown(e, u.id)}
                      >
                        <div className="cell-main">
                          <UserAvatar user={u} className="avatar--small" />
                          <div style={{ minWidth: 0 }}>
                            <div className="cell-title">{displayName(u)}</div>
                            {u.first_name && <div className="cell-sub">{u.email}</div>}
                          </div>
                        </div>
                        <span>{ROLE_LABELS[u.role] ?? u.role}</span>
                        <span className="cell-sub">{u.created_at ? formatDate(u.created_at) : '—'}</span>
                        <span>
                          <span className={`pill ${u.is_active ? 'pill--teal' : 'pill--neutral'}`}>
                            {u.is_active ? 'ใช้งานได้' : 'ระงับ'}
                          </span>
                        </span>
                      </div>
                    ))
                  )}
                </section>
              );
            })}
          </>
        )}
      </section>

      {dialogTeam !== undefined && (
        <TeamDialog
          key={dialogTeam?.id ?? 'new'}
          team={dialogTeam}
          brands={brands}
          onClose={() => setDialogTeam(undefined)}
          onSaved={handleTeamSaved}
          onDeleted={handleTeamSaved}
        />
      )}

      {editingUser && (
        <UserEditDialog
          key={editingUser.id}
          user={editingUser}
          teams={teams}
          onClose={() => setEditingUserId(null)}
          onSaved={handleUserSaved}
        />
      )}
    </div>
  );
}
