import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { UniverseDetailPage } from '@/features/bible/UniverseDetailPage';
import { UniverseEditorPage } from '@/features/bible/UniverseEditorPage';
import { UniverseEntriesPage } from '@/features/bible/UniverseEntriesPage';
import { UniverseEntryDetailPage } from '@/features/bible/UniverseEntryDetailPage';
import { UniverseEntryEditorPage } from '@/features/bible/UniverseEntryEditorPage';
import { UniverseLibraryPage } from '@/features/bible/UniverseLibraryPage';
import { CommandCenterPage } from '@/features/command/CommandCenterPage';
import { IdeaDetailPage } from '@/features/ideas/IdeaDetailPage';
import { IdeaEditorPage } from '@/features/ideas/IdeaEditorPage';
import { IdeaVaultPage } from '@/features/ideas/IdeaVaultPage';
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
            <Route path="/ideas" element={<IdeaVaultPage />} />
            <Route path="/ideas/new" element={<IdeaEditorPage mode="create" />} />
            <Route path="/ideas/:id" element={<IdeaDetailPage />} />
            <Route path="/ideas/:id/edit" element={<IdeaEditorPage mode="edit" />} />
            <Route path="/bible" element={<UniverseLibraryPage />} />
            <Route path="/bible/new" element={<UniverseEditorPage mode="create" />} />
            <Route path="/bible/:id" element={<UniverseDetailPage />} />
            <Route path="/bible/:id/edit" element={<UniverseEditorPage mode="edit" />} />
            <Route path="/bible/:universeId/entries" element={<UniverseEntriesPage />} />
            <Route
              path="/bible/:universeId/entries/new"
              element={<UniverseEntryEditorPage mode="create" />}
            />
            <Route
              path="/bible/:universeId/entries/:entryId"
              element={<UniverseEntryDetailPage />}
            />
            <Route
              path="/bible/:universeId/entries/:entryId/edit"
              element={<UniverseEntryEditorPage mode="edit" />}
            />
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
