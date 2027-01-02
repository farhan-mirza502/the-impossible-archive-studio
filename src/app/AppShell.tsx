import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Archive, Database } from 'lucide-react';
import { ArchiveDrawer } from '@/components/ArchiveDrawer';
import { ModuleIcon } from '@/components/ModuleIcon';
import { DRAWER_MODULES, STUDIO_MODULES } from '@/domain/modules';
import { useStorageStatus } from '@/storage/repository';

const BOTTOM_PRIMARY_IDS = ['command', 'ideas', 'episodes', 'scripts'] as const;

function BrandMark() {
  return (
    <span className="top-bar__mark" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
        <path d="M5 7h14M12 7v12M8.5 19h7" stroke="#E7E0D3" strokeWidth="1.8" strokeLinecap="square" />
        <circle cx="12" cy="3.5" r="1.4" fill="#B08A55" />
      </svg>
    </span>
  );
}

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const storageStatus = useStorageStatus();

  const isIdeasSubroute = location.pathname.startsWith('/ideas/');
  const isBibleSubroute = location.pathname.startsWith('/bible/');
  const currentModule =
    STUDIO_MODULES.find((mod) => mod.route === location.pathname) ??
    (isIdeasSubroute ? STUDIO_MODULES.find((mod) => mod.id === 'ideas') : undefined) ??
    (isBibleSubroute ? STUDIO_MODULES.find((mod) => mod.id === 'bible') : undefined);
  const isSystemSubroute = location.pathname.startsWith('/system/');
  const isDrawerRoute =
    DRAWER_MODULES.some((mod) => mod.route === location.pathname) ||
    isSystemSubroute ||
    isBibleSubroute;

  const primaryBottomModules = BOTTOM_PRIMARY_IDS.map(
    (id) => STUDIO_MODULES.find((mod) => mod.id === id)!,
  );
  const secondaryRailModules = DRAWER_MODULES.filter((mod) => mod.id !== 'system');
  const systemModule = DRAWER_MODULES.find((mod) => mod.id === 'system');

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const toggleDrawer = useCallback(() => setDrawerOpen((prev) => !prev), []);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (location.pathname === '/system/revisions') {
      document.title = 'Revision History — TIA STUDIO';
    } else if (location.pathname === '/system/trash') {
      document.title = 'Trash & Recovery — TIA STUDIO';
    } else if (location.pathname === '/ideas/new') {
      document.title = 'New Idea — TIA STUDIO';
    } else if (isIdeasSubroute && location.pathname.endsWith('/edit')) {
      document.title = 'Edit Idea — TIA STUDIO';
    } else if (isIdeasSubroute) {
      document.title = 'Idea Details — TIA STUDIO';
    } else if (location.pathname === '/bible/new') {
      document.title = 'New Universe — TIA STUDIO';
    } else if (/^\/bible\/[^/]+\/entries\/?$/.test(location.pathname)) {
      document.title = 'Universe Entries — TIA STUDIO';
    } else if (/^\/bible\/[^/]+\/entries\/new\/?$/.test(location.pathname)) {
      document.title = 'New Entry — TIA STUDIO';
    } else if (/^\/bible\/[^/]+\/entries\/[^/]+\/edit\/?$/.test(location.pathname)) {
      document.title = 'Edit Entry — TIA STUDIO';
    } else if (/^\/bible\/[^/]+\/entries\/[^/]+\/?$/.test(location.pathname)) {
      document.title = 'Entry Details — TIA STUDIO';
    } else if (isBibleSubroute && location.pathname.endsWith('/edit')) {
      document.title = 'Edit Universe — TIA STUDIO';
    } else if (isBibleSubroute) {
      document.title = 'Universe Details — TIA STUDIO';
    } else {
      document.title = currentModule
        ? `${currentModule.title} — TIA STUDIO`
        : 'TIA STUDIO — The Impossible Archive';
    }
  }, [currentModule, isBibleSubroute, isIdeasSubroute, location.pathname]);

  const storageStatusLabel =
    storageStatus.status === 'error'
      ? 'Storage Error'
      : storageStatus.status === 'loading'
        ? 'Checking DB'
        : storageStatus.persisted
          ? 'Local · Persistent'
          : 'Local · IndexedDB';

  const pipClass =
    storageStatus.status === 'error'
      ? 'status-pip status-pip--error'
      : storageStatus.persisted
        ? 'status-pip'
        : 'status-pip status-pip--warn';

  return (
    <div className="app-shell app-shell--with-rail">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      {/* Desktop Side Rail (>= 1024px) */}
      <aside className="side-rail" aria-label="Studio navigation">
        <Link to="/" className="side-rail__brand">
          <BrandMark />
          <span className="top-bar__wordmark">
            <span className="top-bar__title">TIA STUDIO</span>
            <span className="top-bar__sub">The Impossible Archive</span>
          </span>
        </Link>

        <nav className="side-rail__group" aria-label="Primary modules">
          <span className="side-rail__group-label">Core Studio</span>
          {primaryBottomModules.map((mod) => {
            const active =
              location.pathname === mod.route || (mod.id === 'ideas' && isIdeasSubroute);
            return (
              <Link
                key={mod.id}
                id={`rail-link-${mod.id}`}
                to={mod.route}
                className={`side-rail__link${active ? ' side-rail__link--active' : ''}`}
              >
                <ModuleIcon id={mod.id} size={17} />
                <span>{mod.title}</span>
              </Link>
            );
          })}
        </nav>

        <nav className="side-rail__group" aria-label="Archive modules">
          <span className="side-rail__group-label">Archive &amp; Release</span>
          {secondaryRailModules.map((mod) => {
            const active =
              location.pathname === mod.route || (mod.id === 'bible' && isBibleSubroute);
            return (
              <Link
                key={mod.id}
                id={`rail-link-${mod.id}`}
                to={mod.route}
                className={`side-rail__link${active ? ' side-rail__link--active' : ''}`}
              >
                <ModuleIcon id={mod.id} size={17} />
                <span>{mod.title}</span>
              </Link>
            );
          })}
        </nav>

        <div className="side-rail__footer">
          {systemModule ? (
            <Link
              id="rail-link-system"
              to={systemModule.route}
              className={`side-rail__link${location.pathname === systemModule.route || isSystemSubroute ? ' side-rail__link--active' : ''}`}
            >
              <ModuleIcon id={systemModule.id} size={17} />
              <span>Data &amp; Backups</span>
            </Link>
          ) : null}
          <span className="meta-label" style={{ padding: '6px 12px 0' }}>
            Local-first · Stage 3
          </span>
        </div>
      </aside>

      {/* Sticky Top Header */}
      <header className="top-bar">
        <Link to="/" className="top-bar__brand top-bar__brand--mobile-only">
          <BrandMark />
          <span className="top-bar__wordmark">
            <span className="top-bar__title">TIA STUDIO</span>
            <span className="top-bar__sub">The Impossible Archive</span>
          </span>
        </Link>

        <div className="top-bar__page-crumb">
          <span className="archive-id">{currentModule?.code ?? 'TIA'}</span>
          <span className="meta-label">{currentModule?.title ?? 'Studio'}</span>
        </div>

        <div className="top-bar__actions">
          <span className="top-bar__status" aria-live="polite">
            <span className={pipClass} aria-hidden="true" />
            <span>{storageStatusLabel}</span>
          </span>
          <Link
            id="header-system-link"
            to="/system"
            className="icon-btn"
            aria-label="Open Data, Backups & System diagnostics"
            title="Data & Backups"
          >
            <Database size={18} strokeWidth={1.65} aria-hidden="true" />
          </Link>
        </div>
      </header>

      {/* Main Content */}
      <main id="main-content" className="app-main" tabIndex={-1}>
        {children}
      </main>

      {/* Mobile Bottom Navigation (5 thumb-zone items) */}
      <nav className="bottom-nav" aria-label="Primary mobile navigation">
        {primaryBottomModules.map((mod) => {
          const isActive = !drawerOpen && location.pathname === mod.route;
          return (
            <Link
              key={mod.id}
              id={`nav-tab-${mod.id}`}
              to={mod.route}
              className={`bottom-nav__item${isActive ? ' bottom-nav__item--active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
            >
              <ModuleIcon id={mod.id} size={20} strokeWidth={isActive ? 1.9 : 1.6} />
              <span>{mod.shortLabel}</span>
            </Link>
          );
        })}

        <button
          id="nav-tab-archive"
          type="button"
          className={`bottom-nav__item${drawerOpen || isDrawerRoute ? ' bottom-nav__item--active' : ''}`}
          aria-expanded={drawerOpen}
          aria-controls="archive-drawer"
          onClick={toggleDrawer}
        >
          <Archive size={20} strokeWidth={drawerOpen || isDrawerRoute ? 1.9 : 1.6} aria-hidden="true" />
          <span>Archive</span>
        </button>
      </nav>

      {/* Archive Bottom-Sheet Drawer */}
      <ArchiveDrawer open={drawerOpen} onClose={closeDrawer} />
    </div>
  );
}
