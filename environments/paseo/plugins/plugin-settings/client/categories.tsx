// The categories of Plugin Settings, in the order the left column lists them, each
// under the heading of its group, like the categories of an editor's preferences.

import type { ComponentType, ReactElement } from 'react';
import { Platform } from 'react-native';

import { CommandButtonsPanel } from './command-buttons/command-buttons-panel';
import { DownloadsPanel } from './downloads-panel';
import { FeaturesSettingsPanel } from './features/features-settings-panel';
import { FoldersPanel } from './folders/folders-panel';
import { LeasesPanel } from './leases/leases-panel';
import { NewChatPanel } from './new-chat/new-chat-panel';
import type { PanelProps } from './panel-props';
import { PeerRoutingPanel } from './peer/routing-panel';
import { ProviderStatusPanel } from './provider-status/provider-status-panel';
import { QuestionAssistPanel } from './question-assist/model-panel';
import { WorkflowPanel } from './workflow/workflow-panel';
import { TodoSettings } from './vendored-modules/todo/controls';

/** The peer pack's use of general second opinions, which the other fields follow when they have no values. */
const OPINION_USE = 'opinion';

/** The start of the name of each field's second-opinion use. */
const OPINION_FIELD_PREFIX = 'opinion-';

/** The peer pack's use of work requests that may write. */
const WORK_USE = 'work';

/** A group of categories in the left column. */
export type CategoryGroup = 'agents' | 'coordination' | 'paseo';

/** One category: its ID in the screen's params, its group, the message key of its texts, and its panel. */
export interface Category {
  /** The category's ID, which the screen's `category` param names. */
  readonly id: string;

  /** The group the category is listed under. */
  readonly group: CategoryGroup;

  /** The key of the category's title and description among the screen's messages. */
  readonly messageKey:
    | 'peerRouting'
    | 'delegation'
    | 'workflow'
    | 'sessionLeases'
    | 'newChat'
    | 'questionAssist'
    | 'commandButtons'
    | 'androidDownloads'
    | 'features'
    | 'todo'
    | 'folders'
    | 'providerStatus';

  /** The panel the right side shows. */
  readonly Panel: ComponentType<PanelProps>;
}

/** The Peer Routing panel: the second opinions of every field. */
function SecondOpinionPanel(props: PanelProps): ReactElement {
  return (
    <PeerRoutingPanel
      {...props}
      isUseShown={(useName) => useName === OPINION_USE || useName.startsWith(OPINION_FIELD_PREFIX)}
      showsPeers={true}
    />
  );
}

/** The Delegation panel: the work requests that may write. */
function DelegationPanel(props: PanelProps): ReactElement {
  return <PeerRoutingPanel {...props} isUseShown={(useName) => useName === WORK_USE} showsPeers={false} />;
}

/** The groups in the order the left column lists them. */
export const CATEGORY_GROUPS: readonly CategoryGroup[] = ['agents', 'coordination', 'paseo'] as const;

/** Every category, in the order the left column lists them. */
export const CATEGORIES: readonly Category[] = [
  { id: 'peer-routing', group: 'agents', messageKey: 'peerRouting', Panel: SecondOpinionPanel },
  { id: 'delegation', group: 'agents', messageKey: 'delegation', Panel: DelegationPanel },
  { id: 'workflow', group: 'agents', messageKey: 'workflow', Panel: WorkflowPanel },
  { id: 'session-leases', group: 'coordination', messageKey: 'sessionLeases', Panel: LeasesPanel },
  { id: 'new-chat', group: 'paseo', messageKey: 'newChat', Panel: NewChatPanel },
  { id: 'question-assist', group: 'paseo', messageKey: 'questionAssist', Panel: QuestionAssistPanel },
  { id: 'command-buttons', group: 'paseo', messageKey: 'commandButtons', Panel: CommandButtonsPanel },
  { id: 'features', group: 'paseo', messageKey: 'features', Panel: FeaturesSettingsPanel },
  { id: 'todo', group: 'paseo', messageKey: 'todo', Panel: TodoSettings },
  { id: 'folders', group: 'paseo', messageKey: 'folders', Panel: FoldersPanel },
  ...(Platform.OS === 'android' ? [
    { id: 'android-downloads', group: 'paseo', messageKey: 'androidDownloads', Panel: DownloadsPanel } as const,
  ] : []),
  { id: 'provider-status', group: 'paseo', messageKey: 'providerStatus', Panel: ProviderStatusPanel },
] as const;

/** The category of `id`, or null when no category has it. */
export function categoryOf(id: string | undefined): Category | null {
  return CATEGORIES.find((category) => category.id === id) ?? null;
}
