import { Link } from 'react-router-dom';
import { ArrowLeft, Compass } from 'lucide-react';
import { EmptyState } from '@/components/StateViews';

export function NotFoundPage() {
  return (
    <div className="stack-lg">
      <header className="page-header">
        <span className="eyebrow">TIA STUDIO · ROUTE</span>
        <h1 className="display-title">Entry Not Found</h1>
      </header>
      <EmptyState
        icon={<Compass size={20} strokeWidth={1.6} />}
        title="No module matches this address"
        description="Return to the Command Center to navigate the ten studio modules or open the Archive drawer."
        actions={
          <Link to="/" className="btn btn--primary">
            <ArrowLeft size={15} aria-hidden="true" />
            Return to Command Center
          </Link>
        }
      />
    </div>
  );
}
