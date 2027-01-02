import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, History, Trash2, X } from 'lucide-react';
import { DRAWER_MODULES } from '@/domain/modules';
import { ModuleIcon } from './ModuleIcon';

interface ArchiveDrawerProps {
  open: boolean;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ArchiveDrawer({ open, onClose }: ArchiveDrawerProps) {
  const location = useLocation();
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const restoreFocusOnCloseRef = useRef(true);

  useEffect(() => {
    if (!open) return;

    restoreFocusOnCloseRef.current = true;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key === 'Tab' && drawerRef.current) {
        const focusable = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);

        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !drawerRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !drawerRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (restoreFocusOnCloseRef.current && previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleLinkClick = () => {
    restoreFocusOnCloseRef.current = false;
    onClose();
  };

  const creativeModules = DRAWER_MODULES.filter((mod) => mod.id !== 'system');
  const systemModule = DRAWER_MODULES.find((mod) => mod.id === 'system');

  return (
    <>
      <div
        className="sheet-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <section
        ref={drawerRef}
        id="archive-drawer"
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="archive-drawer-title"
      >
        <div className="sheet__handle" aria-hidden="true" />
        <header className="sheet__header">
          <div className="stack-sm" style={{ gap: '2px' }}>
            <span className="eyebrow">Archive Index</span>
            <h2 id="archive-drawer-title" className="section-heading">
              Studio Modules
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            id="archive-drawer-close"
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close Archive drawer"
          >
            <X size={20} strokeWidth={1.65} />
          </button>
        </header>

        <div className="sheet__body">
          <div className="stack-sm">
            <span className="meta-label">Reference, Media &amp; Distribution</span>
            <nav className="drawer-grid" aria-label="Secondary studio modules">
              {creativeModules.map((mod) => {
                const isActive =
                  location.pathname === mod.route ||
                  (mod.id === 'bible' && location.pathname.startsWith('/bible/'));
                return (
                  <Link
                    key={mod.id}
                    id={`drawer-link-${mod.id}`}
                    to={mod.route}
                    className={`drawer-link${isActive ? ' drawer-link--active' : ''}`}
                    onClick={handleLinkClick}
                  >
                    <span className="drawer-link__icon">
                      <ModuleIcon id={mod.id} size={17} />
                    </span>
                    <span className="drawer-link__body">
                      <span className="drawer-link__title">{mod.title}</span>
                      <span className="drawer-link__sub">{mod.code}</span>
                    </span>
                    <span className="drawer-link__stage">{mod.plannedStage}</span>
                    <ChevronRight size={16} color="#737B83" aria-hidden="true" />
                  </Link>
                );
              })}
            </nav>
          </div>

          {systemModule ? (
            <div className="stack-sm">
              <span className="meta-label">Storage &amp; Recovery</span>
              <nav className="drawer-grid" aria-label="System and backup tools">
                <Link
                  id="drawer-link-system"
                  to={systemModule.route}
                  className={`drawer-link${location.pathname === systemModule.route ? ' drawer-link--active' : ''}`}
                  onClick={handleLinkClick}
                >
                  <span className="drawer-link__icon">
                    <ModuleIcon id={systemModule.id} size={17} />
                  </span>
                  <span className="drawer-link__body">
                    <span className="drawer-link__title">{systemModule.title}</span>
                    <span className="drawer-link__sub">
                      JSON backups, safe import &amp; storage health
                    </span>
                  </span>
                  <ChevronRight size={16} color="#737B83" aria-hidden="true" />
                </Link>
                <Link
                  id="drawer-link-revisions"
                  to="/system/revisions"
                  className={`drawer-link${location.pathname === '/system/revisions' ? ' drawer-link--active' : ''}`}
                  onClick={handleLinkClick}
                >
                  <span className="drawer-link__icon">
                    <History size={17} strokeWidth={1.65} aria-hidden="true" />
                  </span>
                  <span className="drawer-link__body">
                    <span className="drawer-link__title">Revision History</span>
                    <span className="drawer-link__sub">Inspect, compare &amp; restore snapshots</span>
                  </span>
                  <ChevronRight size={16} color="#737B83" aria-hidden="true" />
                </Link>
                <Link
                  id="drawer-link-trash"
                  to="/system/trash"
                  className={`drawer-link${location.pathname === '/system/trash' ? ' drawer-link--active' : ''}`}
                  onClick={handleLinkClick}
                >
                  <span className="drawer-link__icon">
                    <Trash2 size={17} strokeWidth={1.65} aria-hidden="true" />
                  </span>
                  <span className="drawer-link__body">
                    <span className="drawer-link__title">Trash &amp; Recovery</span>
                    <span className="drawer-link__sub">Recover or permanently delete records</span>
                  </span>
                  <ChevronRight size={16} color="#737B83" aria-hidden="true" />
                </Link>
              </nav>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
