import {
  BarChart3,
  BookOpen,
  Clapperboard,
  Database,
  FileText,
  FolderArchive,
  LayoutDashboard,
  Lightbulb,
  Send,
  Sparkles,
  Users,
  type LucideProps,
} from 'lucide-react';
import type { ModuleId } from '@/domain/modules';

const ICON_MAP = {
  command: LayoutDashboard,
  ideas: Lightbulb,
  bible: BookOpen,
  characters: Users,
  scripts: FileText,
  episodes: Clapperboard,
  assets: FolderArchive,
  prompts: Sparkles,
  publishing: Send,
  analytics: BarChart3,
  system: Database,
} as const;

interface ModuleIconProps extends LucideProps {
  id: ModuleId;
}

export function ModuleIcon({ id, size = 18, strokeWidth = 1.65, ...rest }: ModuleIconProps) {
  const IconComponent = ICON_MAP[id];
  return <IconComponent size={size} strokeWidth={strokeWidth} aria-hidden="true" {...rest} />;
}
