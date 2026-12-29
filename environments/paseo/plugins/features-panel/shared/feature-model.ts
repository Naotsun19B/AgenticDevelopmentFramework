// The shapes the workflow plugin's core/ai-work-parser.js returns, as the panel reads
// them. The parser is plain JavaScript shared with the VS Code panel, so these
// types describe its output rather than being checked against it: when the parser
// gains a field, add it here before the panel reads it.

/** How far one checklist item has got, from its checkbox and result line. */
export type ItemState = 'todo' | 'done' | 'held' | 'skipped' | 'fail' | 'manual' | 'unknown';

/** One checkbox of Tasks.md or Checks.md. */
export interface ChecklistItem {
  /** The item's ID such as T-101 or C-204; absent when the line has none. */
  id?: string | null;

  /** The item's text with Markdown stripped. */
  text: string;

  /** Zero-based line of the checkbox in its document. */
  line: number;

  /** How far the item has got. */
  state: ItemState;

  /** The indented body under the checkbox, as Markdown; empty when there is none. */
  detail?: string;
}

/** One heading's worth of checklist items, such as a Tasks phase. */
export interface ChecklistGroup {
  /** The heading text. */
  title: string;

  /** Zero-based line of the heading. */
  line: number;

  /** Items under the heading, counting the ones ruled out of scope. */
  total: number;

  /** Items under the heading that are still in scope. */
  inScope: number;

  /** Items ticked as done. */
  done: number;

  /** Items put on hold. */
  held: number;

  /** Items ruled out of scope. */
  skipped: number;

  /** The items in document order. */
  items: readonly ChecklistItem[];
}

/** Tasks.md or Checks.md (or their legacy names) of one feature. */
export interface ChecklistSection {
  /** Rounded progress against in-scope items. */
  progress: number;

  /** True when the document exists and parsed. */
  present: true;

  /** 'countOnly' for a legacy document whose items have no checkboxes. */
  kind: 'checklist' | 'countOnly';

  /** Every item, counting the ones ruled out of scope. */
  total: number;

  /** Items still in scope; progress is measured against this. */
  inScope: number;

  /** Items ticked as done. */
  done: number;

  /** Items put on hold. */
  held: number;

  /** Items ruled out of scope. */
  skipped: number;

  /** Items whose last result failed; absent on a legacy document. */
  fail?: number;

  /** Items waiting for a person to check by hand; absent on a legacy document. */
  manual?: number;

  /** The headings and their items. */
  groups: readonly ChecklistGroup[];

  /** The file name that was found, such as Tasks.md. */
  source: string;

  /** Absolute path of the document. */
  file: string;
}

/** A section whose document is missing or failed to parse. */
export interface MissingSection {
  /** False: there is nothing to show. */
  present: false;

  /** Why parsing failed, when the document exists. */
  error?: string;

  /** The file name that failed to parse, when there was one. */
  source?: string;
}

/** One DEC entry of a feature's Decisions.md. */
export interface DecisionEntry {
  /** The entry's ID such as DEC-003. */
  id: string;

  /** The heading text after the ID. */
  title: string;

  /** The status line's value. */
  status: string;

  /** True when the status puts the entry on hold for a person. */
  held: boolean;

  /** Zero-based line of the entry's heading. */
  line: number;

  /** The entry's body as Markdown. */
  detail?: string;
}

/** A feature's Decisions.md. */
export interface DecisionsSection {
  /** True when the document exists and parsed. */
  present: true;

  /** Every entry. */
  total: number;

  /** Entries on hold for a person. */
  held: number;

  /** The entries in file order. */
  entries: readonly DecisionEntry[];

  /** Absolute path of the document. */
  file: string;
}

/** A feature's Behavior.html or Behavior.md. */
export interface BehaviorSection {
  /** True when either document exists. */
  present: boolean;

  /** Absolute path of the document, when present. */
  file?: string;

  /** True when the file found is the generated HTML. */
  isHtml?: boolean;
}

/** A workflow skill whose call condition the feature currently meets. */
export interface SkillBadge {
  /** Command for this feature and workspace. */
  command: string;

  /** The skill name under /workflow:, such as implement. */
  skill: string;

  /** What the command's argument is: the project root plus the feature name, or the feature directory. */
  target: 'root' | 'dir';
}

/** Why a row of the attention view waits for a person. */
export type AttentionReason = 'held' | 'fail' | 'manual';

/** One row of the attention view: something waiting for a person. */
export interface AttentionItem {
  /** The feature it belongs to. */
  feature: string;

  /** Why it waits: on hold, failing, or waiting for a check by hand. */
  reason: AttentionReason;

  /** The item's ID. */
  identifier: string | null;

  /** The item's text. */
  text: string;

  /** The item's body as Markdown. */
  detail: string;

  /** The document that holds it. */
  file: string;

  /** The zero-based line of the item in that document. */
  line: number;

  /** A folding key unique across the panel. */
  key: string;
}

/** Where a feature stands among the phases of its Tasks.md. */
export type PhaseProgress = (
  { kind: 'phase'; current: number; total: number } |
  { kind: 'allDone'; total: number }
);

/** One workflow feature directory. */
export interface Feature {
  /** User review items in display order. */
  attention: readonly AttentionItem[];

  /** Localizable representation of the current stage. */
  phase: PhaseProgress | null;

  /** The directory name. */
  name: string;

  /** Absolute path of the directory. */
  dir: string;

  /** The size route the feature was planned on. */
  route: 'full' | 'lite' | 'direct';

  /** True when the feature still uses the legacy document names. */
  legacy: boolean;

  /** Where the feature stands, such as "Phase 1 / 12"; empty when unknown. */
  stage: string;

  /** The newest modification time among its documents, in epoch milliseconds. */
  mtime: number;

  /** Tasks.md. */
  tasks: ChecklistSection | MissingSection;

  /** Checks.md. */
  checks: ChecklistSection | MissingSection;

  /** Decisions.md. */
  decisions: DecisionsSection | MissingSection;

  /** Behavior.html or Behavior.md. */
  behavior: BehaviorSection;

  /** The skills whose call condition is met, several at once being normal. */
  badges: readonly SkillBadge[];
}

/** DecisionsTbd.md or Backlog.md, counted by priority. */
export interface Ledger {
  /** True when the ledger exists. */
  present: boolean;

  /** Absolute path of the ledger. */
  file?: string;

  /** Open entries. */
  total?: number;

  /** Open entries at P0. */
  p0?: number;

  /** Open entries at P1. */
  p1?: number;

  /** Open entries at P2. */
  p2?: number;

  /** Open entries at P3. */
  p3?: number;
}

/** The ADR folder. */
export interface AdrSummary {
  /** True when the folder has records. */
  present: boolean;

  /** How many records there are. */
  count?: number;

  /** The newest record's name. */
  latestName?: string;

  /** Absolute path of the newest record. */
  latestFile?: string;
}

/** The project-wide registries under .ai-work/Knowledge. */
export interface Knowledge {
  /** DecisionsTbd.md: decisions still to make (D-###). */
  tbd: Ledger;

  /** Backlog.md: work not yet started (B-###). */
  backlog?: Ledger;

  /** The ADRs. */
  adr: AdrSummary;
}

/** One D-### or B-### a WorkOrder line refers to. */
export interface WorkOrderId {
  /** The ID such as D-014. */
  id: string;

  /** Whether the registry still has it open, closed it, or does not know it. */
  state: 'open' | 'closed' | 'unknown';

  /** The registry title, when the ID is open. */
  title?: string;

  /** The matching ledger or archive heading, absent for unknown IDs. */
  target?: {
    /** The document containing the heading. */
    file: string;

    /** Zero-based heading line. */
    line: number;
  };
}

/** One line of a WorkOrder stage. */
export interface WorkOrderStep {
  /** Zero-based line in WorkOrder.md. */
  line: number;

  /** True when the line's checkbox is ticked. */
  checked: boolean;

  /** The IDs the line owns. */
  ids: readonly WorkOrderId[];

  /** Prerequisites in mention order, excluded from commands. */
  dependencies?: readonly WorkOrderId[];

  /** The line's text; empty when the line is bare IDs. */
  text: string;

  /** True when the step may run beside the others. */
  parallel: boolean;

  /** The feature directory already working on it, if any. */
  feature: string | null;

  /** The command that takes it up, if one applies. */
  command: string | null;

  /** True when the step is among the next moves. */
  isNext: boolean;
}

/** One stage of the work order. */
export interface WorkOrderStage {
  /** The stage heading. */
  title: string;

  /** Zero-based line of the heading. */
  line: number;

  /** The condition for moving on to the next stage. */
  condition: string | null;

  /** The stage's lines in order. */
  steps: readonly WorkOrderStep[];

  /** How many lines the stage has. */
  total: number;

  /** How many of them are ticked. */
  ticked: number;
}

/** A line under 未配置 or 順序の外. */
export interface WorkOrderEntry {
  /** Zero-based line in WorkOrder.md. */
  line: number;

  /** The IDs the line owns. */
  ids: readonly WorkOrderId[];

  /** Prerequisites mentioned in the title or handling note. */
  dependencies?: readonly WorkOrderId[];

  /** The line's text; empty when the line is bare IDs. */
  text: string;

  /** The note after the line, if any. */
  note?: string;
}

/** .ai-work/Knowledge/WorkOrder.md. */
export interface WorkOrder {
  /** True when the file exists. */
  present: boolean;

  /** Absolute path of the file. */
  file?: string;

  /** The stages in order. */
  stages?: readonly WorkOrderStage[];

  /** Open IDs no line places yet. */
  unplaced?: readonly WorkOrderEntry[];

  /** Lines deliberately left out of the order. */
  outside?: readonly WorkOrderEntry[];

  /** Hash of the displayed document. */
  revision?: string;

  /** Next unfinished stage available for approval. */
  advanceTo?: string | null;

  /** Whether a recorded approval can be cleared. */
  hasApproval?: boolean;

  /** The stage offering the next steps. */
  currentStage?: string | null;
}

/** One choice a question offered. */
export interface QaOption {
  /** The choice's label. */
  label: string;

  /** The choice's explanation. */
  description: string;
}

/** One question of an AskUserQuestion call. */
export interface QaQuestion {
  /** The short chip shown above the question. */
  header: string;

  /** The question text. */
  question: string;

  /** The choices offered. */
  options: readonly QaOption[];

  /** The answer given, when there is one. */
  answer?: string;
}

/** A question the person typed to the model about a record, with its reply. */
export interface QaFollowUp {
  /** What the person asked. */
  question: string;

  /** What the model answered. */
  reply: string;

  /** When it was asked, ISO 8601; empty in logs older than the field. */
  askedAt: string;

  /** The model that answered, as the setting named it; absent in logs older than the field. */
  model?: string;
}

/** A D-### / B-### / feature the question was about. */
export interface QaReference {
  /** The ID, or the feature name for a feature. */
  id: string;

  /** 'feature', 'tbd', 'backlog' and so on. */
  kind: string;

  /** The referenced item's title. */
  title: string;

  /** Absolute path of the document that holds it; empty when unknown. */
  file: string;

  /** Zero-based line in that document, or -1. */
  line: number;
}

/** One AskUserQuestion call from the question-assist log. */
export interface QaRecord {
  /** The tool call's ID. */
  id: string;

  /** Where the question stands. */
  status: 'open' | 'answered' | 'cancelled' | 'stale';

  /** Whether it asked for an approval or a decision. */
  kind: 'approval' | 'decision';

  /** The feature the question belongs to; empty when unknown. */
  feature: string;

  /** When it was asked, in epoch milliseconds. */
  askedMs: number;

  /** The Claude Code session that asked; empty when unknown. */
  sessionId: string;

  /** The person's latest prompt before the question, shortened. */
  lastPrompt: string;

  /** The tail of what Claude wrote just before asking; empty when none was logged. */
  lead: string;

  /** The questions of the call. */
  questions: readonly QaQuestion[];

  /** The answer typed under "Other", when there is one. */
  freeform?: string;

  /** The explanation someone asked the small model for; empty when none. */
  explanation: string;

  /** Questions typed to the small model about it. */
  followUps: readonly QaFollowUp[];

  /** What the question was about. */
  references: readonly QaReference[];

  /** Absolute path of the log file that holds the record. */
  file: string;

  /** Zero-based line of the record in that file. */
  line: number;
}

/** How many questions one feature has in the log. */
export interface QaFeatureCount {
  /** The feature name; empty for questions with no feature. */
  feature: string;

  /** How many questions it has. */
  count: number;
}

/** The Q&A log at a glance; the records themselves come from the Q&A search. */
export interface QaSummary {
  /** True when a log folder exists. */
  present: boolean;

  /** How many questions the log holds. */
  total: number;

  /** How many of them still wait for an answer. */
  open: number;

  /** Question counts per feature. */
  features: readonly QaFeatureCount[];

  /** Changes whenever the log changes, so the Q&A view knows to search again. */
  revision: string;

  /** Why the log could not be read; absent when it was read. */
  error?: string;
}

/** Everything the panel draws for one workspace directory, except the Q&A records. */
export interface FeaturesSnapshot {
  /** The workspace directory the snapshot was read from. */
  directory: string;

  /** True when the directory has an .ai-work folder at all. */
  hasAiWork: boolean;

  /** The features under .ai-work/Features. */
  features: readonly Feature[];

  /** The registries under .ai-work/Knowledge; null when they could not be read. */
  knowledge: Knowledge | null;

  /** The work order. */
  workOrder: WorkOrder;

  /** The Q&A log at a glance. */
  qa: QaSummary;

  /** Problems met while reading, one line each, for the panel to show. */
  errors: readonly string[];

  /** When the snapshot was read, in epoch milliseconds. */
  generatedAt: number;
}
