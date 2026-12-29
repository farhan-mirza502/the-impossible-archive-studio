export const WORKFLOW_STAGES = [
  'Idea',
  'Writing',
  'Review',
  'Approved',
  'Storyboard',
  'Visual Production',
  'Narration',
  'Editing',
  'Quality Control',
  'Published',
  'Analytics',
] as const;

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

export interface WorkflowStageMeta {
  stage: WorkflowStage;
  index: number;
  code: string;
  phase: 'Development' | 'Production' | 'Release';
}

export const WORKFLOW_STAGE_META: readonly WorkflowStageMeta[] = WORKFLOW_STAGES.map(
  (stage, idx) => ({
    stage,
    index: idx + 1,
    code: String(idx + 1).padStart(2, '0'),
    phase: idx < 4 ? 'Development' : idx < 9 ? 'Production' : 'Release',
  }),
);

export const APPROVAL_GATE_STAGES: readonly WorkflowStage[] = [
  'Review',
  'Quality Control',
];

export function isApprovalGateStage(stage: WorkflowStage): boolean {
  return APPROVAL_GATE_STAGES.includes(stage);
}

export function getNextWorkflowStage(stage: WorkflowStage): WorkflowStage | null {
  const idx = WORKFLOW_STAGES.indexOf(stage);
  if (idx === -1 || idx >= WORKFLOW_STAGES.length - 1) return null;
  return WORKFLOW_STAGES[idx + 1];
}

export function getPreviousWorkflowStage(stage: WorkflowStage): WorkflowStage | null {
  const idx = WORKFLOW_STAGES.indexOf(stage);
  if (idx <= 0) return null;
  return WORKFLOW_STAGES[idx - 1];
}
