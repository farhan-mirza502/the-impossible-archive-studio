import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, X } from 'lucide-react';
import { DRAWER_MODULES } from '@/domain/modules';
import { ModuleIcon } from './ModuleIcon';

interface ArchiveDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function ArchiveDrawer({ open, onClose }: ArchiveDrawerProps) {
  const location = useLocation();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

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
                const isActive = location.pathname === mod.route;
                return (
                  <Link
                    key={mod.id}
                    id={`drawer-link-${mod.id}`}
                    to={mod.route}
                    className={`drawer-link${isActive ? ' drawer-link--active' : ''}`}
                    onClick={onClose}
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
                  onClick={onClose}
                >
                  <span className="drawer-link__icon">
                    <ModuleIcon id={systemModule.id} size={17} />
                  </span>
                  <span className="drawer-link__body">
                    <span className="drawer-link__title">{systemModule.title}</span>
                    <span className="drawer-link__sub">
                      Local IndexedDB health &amp; Drive folder conventions
                    </span>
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
