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
  showSections?: boolean;
  enabledSections?: string[];
  buttons?: PanelButtonConfig[];
  dataDir?: string;
}

export const Config: Schema<Config>;

export interface PanelSectionItem {
  id: string;
  label: string;
  fallbackCommand?: string;
}

export interface PanelSectionProvider {
  id: string;
  priority?: number;
  sections(session: Session): PanelSectionItem[];
  allSections?(): PanelSectionItem[];
  handleSection(session: Session, sectionId: string): Promise<string | void> | string | void;
  status?(session: Session): { subtitle?: string; quickCommand?: string; quickLabel?: string } | undefined;
}

export interface PanelSectionState {
  id: string;
  label: string;
  providerId: string;
  enabled: boolean;
}

export interface PanelButtonState extends Required<PanelButtonConfig> {
  buttonId: string;
  available: boolean;
  plugin: string;
  resolvedDescription: string;
  effectiveLabel: string;
}

export interface PanelDiscoveredCommand {
  command: string;
  canonical: string;
  aliasOf: string;
  plugin: string;
  description: string;
}

export interface PanelState extends Record<string, unknown> {
  title: string;
  subtitle: string;
  quickCommand: string;
  quickLabel: string;
  hasBanner: boolean;
  overridden: boolean;
  /** null follows all providers, [] hides all, other lists may include offline sections. */
  sectionSelection?: readonly string[] | null;
  sections: PanelSectionState[];
  buttons: PanelButtonState[];
  discovered: PanelDiscoveredCommand[];
  limits: {
    maxRows: number;
    maxPerRow: number;
    maxButtons: number;
  };
}

export interface QQButtonMenuService {
  send(session: Session): Promise<boolean>;
  registerProvider(provider: PanelSectionProvider): () => void;
  wrapInteractionSession(session: Session, eventId?: string): Session;
  panelState(): PanelState;
}

export function apply(ctx: Context, config?: Config): void;

declare module '@koishijs/core' {
  interface Context {
    qqButtonMenu: QQButtonMenuService;
  }
}
