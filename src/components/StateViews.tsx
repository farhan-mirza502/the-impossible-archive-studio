import type { ReactNode } from 'react';
import { AlertTriangle, Inbox } from 'lucide-react';

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  badges?: ReactNode;
  actions?: ReactNode;
  centered?: boolean;
}

export function EmptyState({
  icon,
  title,
  description,
  badges,
  actions,
  centered = false,
}: EmptyStateProps) {
  return (
    <div
      className={`state-frame${centered ? ' state-frame--centered' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="state-frame__icon" aria-hidden="true">
        {icon ?? <Inbox size={20} strokeWidth={1.6} />}
      </div>
      <div className="stack-sm">
        <h2 className="state-frame__title">{title}</h2>
        <p className="state-frame__desc">{description}</p>
      </div>
      {badges ? <div className="state-frame__meta">{badges}</div> : null}
      {actions ? <div className="state-frame__actions">{actions}</div> : null}
    </div>
  );
}

interface LoadingStateProps {
  label?: string;
  rows?: number;
}

export function LoadingState({
  label = 'Reading local archive…',
  rows = 3,
}: LoadingStateProps) {
  return (
    <div className="panel stack-md" role="status" aria-live="polite" aria-busy="true">
      <div className="cluster">
        <span className="spinner" aria-hidden="true" />
        <span className="meta-label">{label}</span>
      </div>
      <div className="stack-sm">
        {Array.from({ length: rows }).map((_, index) => (
          <div
            key={index}
            className={`loading-line ${
              index === 0 ? 'loading-line--short' : index === rows - 1 ? 'loading-line--medium' : 'loading-line--full'
            }`}
          />
        ))}
      </div>
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  actions?: ReactNode;
}

export function ErrorState({
  title = 'Local storage error',
  message,
  onRetry,
  retryLabel = 'Try again',
  actions,
}: ErrorStateProps) {
  return (
    <div className="state-frame state-frame--error" role="alert">
      <div className="state-frame__icon" aria-hidden="true">
        <AlertTriangle size={20} strokeWidth={1.65} />
      </div>
      <div className="stack-sm">
        <h2 className="state-frame__title">{title}</h2>
        <p className="state-frame__desc">{message}</p>
      </div>
      {(onRetry || actions) && (
        <div className="state-frame__actions">
          {onRetry ? (
            <button type="button" className="btn btn--secondary" onClick={onRetry}>
              {retryLabel}
            </button>
          ) : null}
          {actions}
        </div>
      )}
    </div>
  );
}
