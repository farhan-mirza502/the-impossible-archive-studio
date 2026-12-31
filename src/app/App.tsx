import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { CommandCenterPage } from '@/features/command/CommandCenterPage';
import { ModulePlaceholderPage } from '@/features/modules/ModulePlaceholderPage';
import { NotFoundPage } from '@/features/not-found/NotFoundPage';
import { SystemPage } from '@/features/system/SystemPage';
import { RevisionHistoryPage } from '@/features/system/RevisionHistoryPage';
import { TrashPage } from '@/features/system/TrashPage';
import { AppShell } from './AppShell';

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AppShell>
          <Routes>
            <Route path="/" element={<CommandCenterPage />} />
            <Route path="/ideas" element={<ModulePlaceholderPage moduleId="ideas" />} />
            <Route path="/bible" element={<ModulePlaceholderPage moduleId="bible" />} />
            <Route path="/characters" element={<ModulePlaceholderPage moduleId="characters" />} />
            <Route path="/scripts" element={<ModulePlaceholderPage moduleId="scripts" />} />
            <Route path="/episodes" element={<ModulePlaceholderPage moduleId="episodes" />} />
            <Route path="/assets" element={<ModulePlaceholderPage moduleId="assets" />} />
            <Route path="/prompts" element={<ModulePlaceholderPage moduleId="prompts" />} />
            <Route path="/publishing" element={<ModulePlaceholderPage moduleId="publishing" />} />
            <Route path="/analytics" element={<ModulePlaceholderPage moduleId="analytics" />} />
            <Route path="/system" element={<SystemPage />} />
            <Route path="/system/revisions" element={<RevisionHistoryPage />} />
            <Route path="/system/trash" element={<TrashPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </AppShell>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
