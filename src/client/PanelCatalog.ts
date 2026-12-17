import type { ComponentType } from 'react';
import type { RestorePreview, WhaleView } from '../contracts.js';
import type { WhaleController } from './WhaleController.js';
import { ChatPanel, JournalPanel, LearningPanel, PersonalityPanel, SettingsPanel } from './WhalePanels.js';

export interface PanelProps {
  controller: WhaleController;
  view: WhaleView;
  pending: boolean;
  chatting: boolean;
  preview?: RestorePreview;
}
export interface PanelDefinition {
  title: string;
  icon: string;
  component: ComponentType<PanelProps>;
}

/** Object order is nav order. Stable keys keep drafts mounted while a different drawer is visible. */
export const panels = {
  chat: { title: '聊一会儿', icon: 'M4 4h16v12H9l-5 4ZM8 8h8M8 12h5', component: ChatPanel },
  journal: { title: '共同日记', icon: 'M4 4h6l2 2 2-2h6v16h-6l-2 1-2-1H4ZM12 7v13M7 9h2M15 9h2', component: JournalPanel },
  learning: { title: '学习收件箱', icon: 'M4 6h16v14H4ZM8 3v6M16 3v6M8 13h8M8 16h5', component: LearningPanel },
  personality: { title: '人格与语气', icon: 'M12 3a5 5 0 100 10 5 5 0 000-10ZM4 21c0-7 16-7 16 0', component: PersonalityPanel },
  settings: { title: '问候与存档', icon: 'M4 7h16M4 17h16M9 4v6M16 14v6', component: SettingsPanel },
} satisfies Record<string, PanelDefinition> & { home?: never; screen?: never; status?: never };

export type PanelId = keyof typeof panels;
export const panelIds = Object.keys(panels) as PanelId[];
