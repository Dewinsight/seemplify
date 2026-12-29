import { ProductMark } from './components/ProductMark';
import { BrowserRouter as Router, Routes, Route, Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useState, useEffect } from 'react';
import { Dashboard, Rules, Analyze, ScoringPolicy, AdminUsers, Login, Register, VerifyOtp, ForgotPassword, ResetPassword, ProjectDetail, Profile, OnboardingPage, InvitesPage, Help, PublicHelp, PublicHelpFull } from './pages';
import { AuthProvider, useAuth } from './context/AuthContext';
import InviteNotificationPopup from './components/InviteNotificationPopup';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import api, { getLogoUrl } from './api';
import { getUserDisplayName, getUserInitials } from './utils/userDisplay';
import { hasAnyCapability } from './utils/access';

// Icons as simple SVG components
const DashboardIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M6.1 2.6L7.7 2.6C10.15 2.6 11.2 3.65 11.2 6.1L11.2 9.5C11.2 11.95 10.15 13 7.7 13L6.1 13C3.65 13 2.6 11.95 2.6 9.5L2.6 6.1C2.6 3.65 3.65 2.6 6.1 2.6ZM15.9 2.6L18.3 2.6C20.47 2.6 21.4 3.53 21.4 5.7C21.4 7.87 20.47 8.8 18.3 8.8L15.9 8.8C13.73 8.8 12.8 7.87 12.8 5.7C12.8 3.53 13.73 2.6 15.9 2.6ZM16.3 10.4L17.9 10.4C20.35 10.4 21.4 11.45 21.4 13.9L21.4 17.9C21.4 20.35 20.35 21.4 17.9 21.4L16.3 21.4C13.85 21.4 12.8 20.35 12.8 17.9L12.8 13.9C12.8 11.45 13.85 10.4 16.3 10.4ZM7.95 14.6L5.85 14.6C3.58 14.6 2.6 15.57 2.6 17.85L2.6 18.15C2.6 20.42 3.58 21.4 5.85 21.4L7.95 21.4C10.22 21.4 11.2 20.42 11.2 18.15L11.2 17.85C11.2 15.57 10.22 14.6 7.95 14.6Z" /></svg>
);

const InitiativesIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M3.33 9.63A1.4 1.4 0 0 1 2.77 9.07A1.4 1.4 0 0 1 2.66 8.01A1.4 1.4 0 0 1 3.33 7.17L11.33 2.77A1.4 1.4 0 0 1 12.67 2.77L20.67 7.17A1.4 1.4 0 0 1 21.23 7.73A1.4 1.4 0 0 1 21.34 8.79A1.4 1.4 0 0 1 20.67 9.63L12.67 14.03A1.4 1.4 0 0 1 11.33 14.03L3.33 9.63ZM6.36 13.01L3.44 14.54A1.2 1.2 0 0 0 2.85 15.24A1.2 1.2 0 0 0 2.94 16.16A1.2 1.2 0 0 0 3.44 16.66L11.44 20.86A1.2 1.2 0 0 0 12.56 20.86L20.56 16.66A1.2 1.2 0 0 0 21.06 15.04A1.2 1.2 0 0 0 20.56 14.54L17.64 13.01L13.4 15.34A2.9 2.9 0 0 1 10.6 15.34L6.36 13.01Z" /></svg>
);

const RulesIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M8.5 2L15.5 2C18.65 2 20 3.35 20 6.5L20 17.5C20 20.65 18.65 22 15.5 22L8.5 22C5.35 22 4 20.65 4 17.5L4 6.5C4 3.35 5.35 2 8.5 2ZM15.6 6.45L8.4 6.45A.95 .95 0 0 0 7.45 7.4A.95 .95 0 0 0 8.4 8.35L15.6 8.35A.95 .95 0 0 0 16.55 7.4A.95 .95 0 0 0 15.6 6.45ZM15.6 11.05L8.4 11.05A.95 .95 0 0 0 7.45 12A.95 .95 0 0 0 8.4 12.95L15.6 12.95A.95 .95 0 0 0 16.55 12A.95 .95 0 0 0 15.6 11.05ZM12.2 15.65L8.4 15.65A.95 .95 0 0 0 7.45 16.6A.95 .95 0 0 0 8.4 17.55L12.2 17.55A.95 .95 0 0 0 13.15 16.6A.95 .95 0 0 0 12.2 15.65Z" /></svg>
);

const ScoringIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M4.75 17L4.75 3.6A1.15 1.15 0 0 0 3.6 2.45A1.15 1.15 0 0 0 2.45 3.6L2.45 17Q2.45 21.55 7 21.55L20.4 21.55A1.15 1.15 0 0 0 21.55 20.4A1.15 1.15 0 0 0 20.4 19.25L7 19.25Q5.78 19.25 5.26 18.74Q4.75 18.22 4.75 17ZM10.73 9.45L6.93 13.85A1.15 1.15 0 0 0 7.05 15.47A1.15 1.15 0 0 0 7.88 15.75A1.15 1.15 0 0 0 8.67 15.35L11.75 11.79L13.88 13.5A1.15 1.15 0 0 0 15.5 13.32L20.5 7.12A1.15 1.15 0 0 0 20.74 6.28A1.15 1.15 0 0 0 20.32 5.5A1.15 1.15 0 0 0 19.48 5.26A1.15 1.15 0 0 0 18.7 5.68L14.42 10.99L12.32 9.3A1.15 1.15 0 0 0 10.73 9.45Z" /></svg>
);

const OrgIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M13.82 8.93A3.44 3.44 0 0 0 16.2 9.88A3.44 3.44 0 0 0 18.63 8.87A3.44 3.44 0 0 0 19.64 6.44A3.44 3.44 0 0 0 18.63 4.01A3.44 3.44 0 0 0 16.2 3A3.44 3.44 0 0 0 13.77 4.01A3.44 3.44 0 0 0 13.38 4.47Q14.09 5.68 14.09 7.19Q14.09 8.11 13.82 8.93ZM8.6 11.18A3.99 3.99 0 0 1 4.61 7.19A3.99 3.99 0 0 1 8.6 3.2A3.99 3.99 0 0 1 12.59 7.19A3.99 3.99 0 0 1 8.6 11.18ZM18.41 18.74L16.97 18.74Q17.13 17.94 17.13 16.98Q17.13 14.01 15.63 12.51Q14.57 11.45 12.77 11.14C13.13 11.07 13.54 11.04 13.99 11.04L18.41 11.04C21.11 11.04 22.27 12.19 22.27 14.89C22.27 17.59 21.11 18.74 18.41 18.74ZM6.03 12.51L11.16 12.51C14.29 12.51 15.63 13.85 15.63 16.98C15.63 20.1 14.29 21.44 11.16 21.44L6.03 21.44C2.91 21.44 1.57 20.1 1.57 16.98C1.57 13.85 2.91 12.51 6.03 12.51Z" /></svg>
);

const InvitesIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M7 4.4L17 4.4C20.5 4.4 22 5.9 22 9.4L22 14.6C22 18.1 20.5 19.6 17 19.6L7 19.6C3.5 19.6 2 18.1 2 14.6L2 9.4C2 5.9 3.5 4.4 7 4.4ZM11.16 11.83L6.37 8.24A.95 .95 0 0 0 5.04 8.43A.95 .95 0 0 0 4.86 9.13A.95 .95 0 0 0 5.23 9.76L10.03 13.36A.95 .95 0 0 0 10.05 13.37Q12 14.77 13.95 13.37A.95 .95 0 0 0 13.97 13.36L18.77 9.76A.95 .95 0 0 0 18.96 8.43A.95 .95 0 0 0 17.63 8.24L12.84 11.83Q12 12.43 11.16 11.83Z" /></svg>
);

const HelpIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="20" height="20"><path fillRule="evenodd" d="M2 12A10 10 0 0 0 12 22A10 10 0 0 0 22 12A10 10 0 0 0 12 2A10 10 0 0 0 2 12ZM12 5.75Q8.15 5.75 8.15 9.4A1.05 1.05 0 0 0 9.2 10.45A1.05 1.05 0 0 0 10.25 9.4Q10.25 7.85 12 7.85Q13.75 7.85 13.75 9.3Q13.75 9.83 12.75 10.56Q10.95 11.88 10.95 13.4A1.05 1.05 0 0 0 11.26 14.14A1.05 1.05 0 0 0 12 14.45A1.05 1.05 0 0 0 13.05 13.4Q13.05 12.94 13.99 12.25Q15.85 10.9 15.85 9.3Q15.85 5.75 12 5.75ZM13.05 17L13.05 16.9A1.05 1.05 0 0 0 12 15.85A1.05 1.05 0 0 0 10.95 16.9L10.95 17A1.05 1.05 0 0 0 12 18.05A1.05 1.05 0 0 0 13.05 17Z" /></svg>
);

const MenuIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph" width="24" height="24"><path fillRule="evenodd" d="M20 5.25L4 5.25A1.15 1.15 0 0 0 2.85 6.4A1.15 1.15 0 0 0 4 7.55L20 7.55A1.15 1.15 0 0 0 21.15 6.4A1.15 1.15 0 0 0 20 5.25ZM20 10.85L4 10.85A1.15 1.15 0 0 0 2.85 12A1.15 1.15 0 0 0 4 13.15L20 13.15A1.15 1.15 0 0 0 21.15 12A1.15 1.15 0 0 0 20 10.85ZM20 16.45L4 16.45A1.15 1.15 0 0 0 2.85 17.6A1.15 1.15 0 0 0 4 18.75L20 18.75A1.15 1.15 0 0 0 21.15 17.6A1.15 1.15 0 0 0 20 16.45Z" /></svg>
);

const Logo = () => (
  <Link to="/" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', textDecoration: 'none' }}>
    <ProductMark size={32} />
    <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1 }}>
      <span style={{ fontFamily: 'var(--suite-font)', fontWeight: 800, fontSize: '1.5rem', color: 'var(--text-primary)', letterSpacing: '-0.5px' }}>MOSAIC</span>
    </div>
  </Link>
);

const Sidebar = ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => {
  const { user, logout, activeOrganization, organizations, switchOrganization, activeDepartment, switchDepartment } = useAuth();
  const { toggleTheme, theme } = useTheme();
  const [adminDepartments, setAdminDepartments] = useState<any[]>([]);
  const [deptDropdownOpen, setDeptDropdownOpen] = useState(false);
  const [orgDropdownOpen, setOrgDropdownOpen] = useState(false);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
  const location = useLocation();

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => setSystemPrefersDark(mq.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const isActive = (path: string) => location.pathname === path;
  const isAdmin = activeOrganization?.isAdmin || false;
  const canManageScoring = hasAnyCapability(activeOrganization, ['scoring.manage']);
  const displayName = getUserDisplayName(user, 'User');
  const initials = getUserInitials(user, 'U');

  useEffect(() => {
    if (isAdmin) {
      api.get('/departments').then(res => setAdminDepartments(res.data)).catch(console.error);
    }
  }, [isAdmin, activeOrganization]);

  const availableDepartments = isAdmin
    ? adminDepartments
    : (activeOrganization?.permissions?.map((p: any) => p.department) || []);

  const navItems = [
    { path: '/', label: 'Dashboard', icon: <DashboardIcon /> },
    { path: '/analyze', label: 'Initiatives', icon: <InitiativesIcon /> },
    { path: '/rules', label: 'Rules', icon: <RulesIcon /> },
    ...(canManageScoring ? [{ path: '/scoring-policy', label: 'Scoring Policy', icon: <ScoringIcon /> }] : []),
    { path: '/invites', label: 'Invites', icon: <InvitesIcon /> },
    { path: '/help', label: 'Help', icon: <HelpIcon /> },
    ...(isAdmin ? [{ path: '/admin/organization', label: 'Organization', icon: <OrgIcon /> }] : []),
  ];

  const handleNavClick = () => {
    if (window.innerWidth <= 768) onClose();
  };

  if (!user) return null;

  return (
    <>
      {/* Overlay for mobile */}
      <div className={`sidebar-overlay ${isOpen ? 'open' : ''}`} onClick={onClose} />

      <aside className={`sidebar ${isOpen ? 'open' : ''}`}>
        {/* Logo & Close Button Row */}
        <div className="sidebar-logo" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Logo />
          <button
            className="show-mobile"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: '1.5rem', cursor: 'pointer', padding: '0.5rem' }}
          >
            ✕
          </button>
        </div>

        {/* Organization - always show when user has orgs */}
        {organizations.length > 0 && (
          <div style={{ padding: '0 1rem', marginBottom: '0.5rem' }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '0.3rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Organization</div>
            {organizations.length > 1 ? (
              <>
                <button
                  onClick={() => setOrgDropdownOpen(!orgDropdownOpen)}
                  style={{
                    width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    background: 'rgba(155, 81, 224, 0.1)', border: '1px solid rgba(155, 81, 224, 0.3)',
                    borderRadius: '8px', padding: '0.6rem 0.8rem', color: 'var(--text-primary)',
                    cursor: 'pointer', fontSize: '0.85rem'
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{activeOrganization?.name || 'Select Org'}</span>
                  <span style={{ fontSize: '0.7rem' }}>▼</span>
                </button>
                {orgDropdownOpen && (
                  <div style={{ marginTop: '0.5rem', background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', borderRadius: '8px', overflow: 'hidden' }}>
                    {organizations.map((org) => (
                      <div
                        key={org._id}
                        onClick={() => {
                          switchOrganization(org);
                          setOrgDropdownOpen(false);
                        }}
                        style={{
                          padding: '0.6rem 0.8rem', cursor: 'pointer', fontSize: '0.85rem',
                          fontWeight: activeOrganization?._id === org._id ? 'bold' : 'normal',
                          background: activeOrganization?._id === org._id ? 'rgba(155, 81, 224, 0.15)' : 'transparent'
                        }}
                      >
                        {org.name}
                        {org.isAdmin && <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem', opacity: 0.6 }}>Admin</span>}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div style={{
                padding: '0.6rem 0.8rem', background: 'rgba(155, 81, 224, 0.1)', border: '1px solid rgba(155, 81, 224, 0.3)',
                borderRadius: '8px', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)'
              }}>
                {activeOrganization?.name || 'No organization'}
              </div>
            )}
          </div>
        )}

        {/* Navigation */}
        <nav className="sidebar-nav">
          {navItems.map(item => (
            <Link
              key={item.path}
              to={item.path === '/analyze' ? '/analyze?tab=view' : item.path}
              className={`sidebar-nav-item ${isActive(item.path) ? 'active' : ''}`}
              onClick={handleNavClick}
            >
              {item.icon}
              {item.label}
            </Link>
          ))}
        </nav>

        {/* Footer - User Info & Controls */}
        <div className="sidebar-footer">
          {/* Organization Logo - prominent branding above user info */}
          {(() => {
            const mode = activeOrganization?.logoMode || 'all';
            const showInDark = mode === 'all' || mode === 'dark' || (mode === 'system' && systemPrefersDark);
            const showInLight = mode === 'all' || mode === 'light' || (mode === 'system' && !systemPrefersDark);
            const isDark = theme === 'dark' || ((theme as string) === 'system' && systemPrefersDark);
            const shouldShow = (isDark ? showInDark : showInLight) && (
              mode === 'all' ? activeOrganization?.logo :
              isDark ? activeOrganization?.logoDark : activeOrganization?.logoLight
            );
            const logoPath = mode === 'all'
              ? activeOrganization?.logo
              : isDark ? activeOrganization?.logoDark : activeOrganization?.logoLight;
            const bg = activeOrganization?.logoBackground || 'transparent';
            const containerBg = bg === 'transparent' ? 'transparent' : bg;
            return shouldShow && logoPath ? (
              <div style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                marginBottom: '1.25rem',
                padding: '1rem',
                background: containerBg,
                border: containerBg === 'transparent' ? '1px solid var(--glass-border)' : 'none',
                borderRadius: '12px'
              }}>
                <img
                  src={getLogoUrl(logoPath) || ''}
                  alt={activeOrganization!.name}
                  style={{
                    width: 80,
                    height: 80,
                    objectFit: 'contain',
                    borderRadius: '10px'
                  }}
                />
              </div>
            ) : null;
          })()}
          {/* User Info */}
          <Link to="/profile" onClick={handleNavClick} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', textDecoration: 'none', color: 'inherit', marginBottom: '1rem' }}>
            <div className="user-mark" aria-hidden="true">
              {initials}
            </div>
            <div style={{ flex: 1, lineHeight: 1.2 }}>
              <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{displayName}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{isAdmin ? 'Admin' : (activeDepartment?.name || 'No Dept')}</div>
            </div>
          </Link>

          {/* Department Switcher */}
          {(availableDepartments.length > 0 || isAdmin) && (
            <div style={{ marginBottom: '1rem' }}>
              <button
                onClick={() => setDeptDropdownOpen(!deptDropdownOpen)}
                style={{
                  width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  background: 'rgba(255,255,255,0.05)', border: '1px solid var(--glass-border)',
                  borderRadius: '8px', padding: '0.6rem 0.8rem', color: 'var(--text-primary)',
                  cursor: 'pointer', fontSize: '0.85rem'
                }}
              >
                <span>{activeDepartment?.name || (isAdmin ? 'All Departments' : 'Select Dept')}</span>
                <span style={{ fontSize: '0.7rem' }}>▼</span>
              </button>
              {deptDropdownOpen && (
                <div style={{ marginTop: '0.5rem', background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', borderRadius: '8px', overflow: 'hidden' }}>
                  {isAdmin && (
                    <div onClick={() => { switchDepartment(null); setDeptDropdownOpen(false); }}
                      style={{ padding: '0.6rem 0.8rem', cursor: 'pointer', fontSize: '0.85rem', fontWeight: activeDepartment === null ? 'bold' : 'normal', background: activeDepartment === null ? 'rgba(214,54,55,0.1)' : 'transparent' }}>
                      All Departments
                    </div>
                  )}
                  {availableDepartments.map((dept: any) => (
                    <div key={dept._id} onClick={() => { switchDepartment(dept); setDeptDropdownOpen(false); }}
                      style={{ padding: '0.6rem 0.8rem', cursor: 'pointer', fontSize: '0.85rem', background: activeDepartment?._id === dept._id ? 'rgba(214,54,55,0.1)' : 'transparent' }}>
                      {dept.name}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Actions Row */}
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button onClick={toggleTheme} title="Toggle Theme"
              style={{ flex: 1, background: 'rgba(255,255,255,0.05)', border: '1px solid var(--glass-border)', borderRadius: '8px', padding: '0.6rem', color: 'var(--text-primary)', cursor: 'pointer', fontSize: '1rem' }}>
              {theme === 'dark' ? '☀️' : '🌙'}
            </button>
            <button onClick={logout}
              style={{ flex: 2, background: 'var(--brand-primary)', border: 'none', borderRadius: '8px', padding: '0.6rem', color: 'white', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>
              Logout
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};

const MobileHeader = ({ onMenuClick }: { onMenuClick: () => void }) => {
  const { activeOrganization } = useAuth();
  return (
    <header className="mobile-header">
      <Logo />
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
        {activeOrganization?.name && (
          <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
            {activeOrganization.name}
          </span>
        )}
        <button className="hamburger-btn" onClick={onMenuClick}>
          <MenuIcon />
        </button>
      </div>
    </header>
  );
};

const AppLayout = () => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { isAuthenticated, activeOrganization, activeDepartment } = useAuth();

  if (!isAuthenticated) {
    return <Outlet />;
  }

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <MobileHeader onMenuClick={() => setSidebarOpen(true)} />
      <main className="main-content">
        {/* Context bar: Organization + Department */}
        {(activeOrganization || activeDepartment) && (
          <div style={{
            padding: '0.5rem 0', marginBottom: '1rem', background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid var(--glass-border)',
            fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'flex', gap: '1rem', flexWrap: 'wrap'
          }}>
            {activeOrganization?.name && (
              <span><strong>Organization:</strong> {activeOrganization.name}</span>
            )}
            {activeDepartment && (
              <span><strong>Department:</strong> {activeDepartment.name}</span>
            )}
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
};

const ProtectedRoute = () => {
  const { isAuthenticated, isLoading, needsOnboarding } = useAuth();
  const location = useLocation();

  if (isLoading) return <div className="glass-panel">Loading...</div>;
  if (!isAuthenticated) return <Navigate to="/login" />;

  // If user needs onboarding and isn't already on /setup, redirect there
  if (needsOnboarding && location.pathname !== '/setup') {
    return <Navigate to="/setup" />;
  }

  return (
    <>
      <InviteNotificationPopup />
      <Outlet />
    </>
  );
};

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Router>
          <Routes>
            {/* Public Routes - No Layout */}
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/verify" element={<VerifyOtp />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/help" element={<PublicHelp />} />
            <Route path="/docs" element={<PublicHelpFull />} />

            {/* Protected Routes */}
            <Route element={<ProtectedRoute />}>
              {/* Onboarding - NO sidebar */}
              <Route path="/setup" element={<OnboardingPage />} />

              {/* Main app - WITH sidebar */}
              <Route element={<AppLayout />}>
                <Route path="/" element={<Dashboard />} />
                <Route path="/analyze" element={<Analyze />} />
                <Route path="/rules" element={<Rules />} />
                <Route path="/rules/new" element={<Rules />} />
                <Route path="/scoring-policy" element={<ScoringPolicy />} />
                <Route path="/invites" element={<InvitesPage />} />
                <Route path="/help" element={<Help />} />
                <Route path="/projects/:id" element={<ProjectDetail />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="/admin/organization" element={<AdminUsers />} />
              </Route>
            </Route>
          </Routes>
        </Router>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
