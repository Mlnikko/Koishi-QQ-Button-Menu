import { Context, Schema, Session } from 'koishi';

export const name: 'qq-button-menu';

export type PanelButtonMode = 'auto' | 'execute' | 'input';
export type PanelButtonScope = 'both' | 'group' | 'direct';

export interface PanelButtonConfig {
  command: string;
  label?: string;
  mode?: PanelButtonMode;
  scope?: PanelButtonScope;
  adminOnly?: boolean;
  enabled?: boolean;
}

export interface Config {
  title?: string;
  subtitle?: string;
  quickCommand?: string;
  quickLabel?: string;
  bannerUrl?: string;
  bannerAlt?: string;
  bannerWidth?: number;
  bannerHeight?: number;
  allowedUsers?: string[];
  adminUsers?: string[];
  groupChat?: boolean;
  openOnBareMention?: boolean;
  commandName?: string;
  enabledSections?: string[];
  buttons?: PanelButtonConfig[];
  dataDir?: string;
}

export const Config: Schema<Config>;

export interface PanelSectionItem {
  id: string;
  label: string;
}

export interface PanelSectionProvider {
  id: string;
  priority?: number;
  sections(session: Session): PanelSectionItem[];
  allSections?(): PanelSectionItem[];
  handleSection(session: Session, sectionId: string): Promise<string | void> | string | void;
  status?(session: Session): { subtitle?: string; quickCommand?: string; quickLabel?: string } | undefined;
}

export interface QQButtonMenuService {
  send(session: Session): Promise<boolean>;
  registerProvider(provider: PanelSectionProvider): () => void;
  wrapInteractionSession(session: Session, eventId?: string): Session;
  panelState(): Record<string, unknown>;
}

export function apply(ctx: Context, config?: Config): void;

declare module '@koishijs/core' {
  interface Context {
    qqButtonMenu: QQButtonMenuService;
  }
}
