import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[TIA STUDIO] Uncaught UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleReturnHome = (): void => {
    this.setState({ hasError: false, message: '' });
    window.location.assign('/');
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px 16px',
        }}
      >
        <div
          className="state-frame state-frame--error"
          style={{ width: '100%', maxWidth: '520px' }}
          role="alert"
        >
          <div className="state-frame__icon" aria-hidden="true">
            <AlertTriangle size={20} strokeWidth={1.65} />
          </div>
          <div className="stack-sm">
            <span className="eyebrow">TIA STUDIO — RECOVERY</span>
            <h1 className="state-frame__title">The interface encountered an error</h1>
            <p className="state-frame__desc">
              Your local archive data stored in IndexedDB has not been deleted. You can reload the
              studio safely or return to the Command Center.
            </p>
            <p className="archive-id" style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
              {this.state.message}
            </p>
          </div>
          <div className="state-frame__actions">
            <button
              id="error-boundary-reload"
              type="button"
              className="btn btn--primary"
              onClick={this.handleReload}
            >
              <RefreshCw size={15} aria-hidden="true" />
              Reload studio
            </button>
            <button
              id="error-boundary-home"
              type="button"
              className="btn btn--ghost"
              onClick={this.handleReturnHome}
            >
              Command Center
            </button>
          </div>
        </div>
      </main>
    );
  }
}
