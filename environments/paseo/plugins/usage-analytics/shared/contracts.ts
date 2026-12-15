import { defineRpc, defineSettings, type RpcInput } from '@getpaseo/plugin';
import { z } from 'zod';

import { weeklySeries } from './vendored-modules/weekly-usage/weekly';

/** The current and previous quota windows, independent of project filters. */
export const weeklyUsage = defineRpc({
  name: 'usage.weekly',
  input: z.object({}),
  output: z.array(weeklySeries.omit({ id: true })),
});

/** Supported calendar shortcuts. */
export const PERIODS = [
  'today', 'yesterday', 'this-week', 'last-week', 'last-7-days', 'last-4-weeks',
  'this-month', 'last-month', 'this-year', 'last-year', 'all',
] as const;

/** Breakdowns offered by the dashboard. */
export const GROUPS = ['day', 'week', 'month', 'model', 'project', 'provider', 'heatmap'] as const;
/** Display currencies supported by the local reference-rate table. */
export const CURRENCIES = ['USD', 'JPY', 'EUR', 'GBP'] as const;

/** Languages the exported Wrapped HTML document is written in. */
export const REPORT_LANGUAGES = ['en', 'ja'] as const;

/** Kinds of log import: every log file, or only the files changed since the last imported day. */
export const IMPORT_KINDS = ['full', 'since-last-day'] as const;

/** One kind of log import. */
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Minutes between automatic attempts on the selected host. */
export const IMPORT_INTERVAL_MINUTES = 15;

/** One opt-in shared by all clients on this host. */
export const importPreferences = defineSettings({
  id: 'imports',
  scope: 'host',
  version: 1,
  schema: z.object({ shouldAutoImport: z.boolean().default(false) }),
});

/**
 * Display choices that this device keeps between visits to the dashboard.
 * Device settings belong to the client, so the server must not register this definition.
 * A custom date range is not among them: every visit starts from the remembered period.
 */
export const displayPreferences = defineSettings({
  id: 'display',
  scope: 'device',
  version: 1,
  // Fields added later have defaults, so documents saved by earlier versions still parse.
  // Earlier versions also stored a start and end date; parsing drops those unknown keys.
  schema: z.object({
    currency: z.enum(CURRENCIES).default('USD'),
    period: z.enum(PERIODS).default('this-month'),
  }),
});

/** Display choices that this device remembers. */
export type DisplayPreferences = z.output<typeof displayPreferences.schema>;

const query = z.object({
  period: z.enum(PERIODS),
  group: z.enum(GROUPS),
  model: z.string().max(255).optional(),
  project: z.string().max(255).optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  currency: z.enum(CURRENCIES).optional(),
});

const tokens = z.object({
  input: z.number().nullable(),
  output: z.number().nullable(),
  cache_read: z.number().nullable(),
  cache_write: z.number().nullable(),
  reasoning: z.number().nullable(),
  total: z.number().nullable(),
  without_cache_read: z.number().nullable(),
});

const overview = z.object({
  records: z.number(),
  responses: z.number(),
  usage_events: z.number(),
  sessions: z.number(),
  subagent_sessions: z.number(),
  active_days: z.number(),
  tokens_per_active_day: z.number().nullable(),
  tokens_per_active_week: z.number().nullable(),
  tokens,
  known_records: z.record(z.string(), z.number()),
  cache_read_ratio: z.number().nullable(),
});

const usage = overview.extend({
  start: z.string().nullable(),
  end: z.string().nullable(),
  timezone: z.string(),
  period_open: z.boolean(),
  groups: z.array(overview.extend({ key: z.union([z.string(), z.number()]).nullable() })),
  groups_truncated: z.boolean().optional(),
  coverage: z.array(z.object({ start: z.string(), end: z.string(), source: z.string().optional() })),
  pricing: z.object({
    currency: z.string(),
    estimated_cost: z.string().nullable(),
    priced_records: z.number(),
    unpriced_records: z.number(),
    rate_date: z.string().nullable(),
    exchange_rate_date: z.string().optional(),
    estimated_cache_savings: z.string().nullable(),
    groups: z.array(z.object({
      key: z.union([z.string(), z.number()]).nullable(), estimated_cost: z.string(),
    })),
  }),
});

const wrappedSeries = z.array(z.object({
  key: z.string().nullable(), total: z.number().nullable(), records: z.number(),
}));
const reportQuery = z.object({
  id: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  year: z.number().int().min(2000).max(9998).optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  isPublic: z.boolean(),
  currency: z.enum(CURRENCIES).optional(),
});

/** Query the selected host's ADF usage store. */
export const usageSummary = defineRpc({ name: 'usage.summary', input: query, output: usage });

const projectCatalog = z.object({
  projects: z.array(z.object({
    id: z.string().nullable(),
    name: z.string().nullable(),
    isShared: z.boolean(),
  })),
});

/** List the selected host's imported projects and their publication settings. */
export const usageProjects = defineRpc({ name: 'usage.projects', input: z.object({}), output: projectCatalog });

/** Change one project's setting without replacing the other projects' choices. */
export const setProjectSharing = defineRpc({
  name: 'usage.set-project-sharing',
  input: z.object({ id: z.string().min(1).max(512), isShared: z.boolean() }),
  output: projectCatalog,
});

/** Serialize an aggregate in a format other tools can use. */
export const usageExport = defineRpc({
  name: 'usage.export',
  input: query.extend({ format: z.enum(['json', 'markdown', 'csv']) }),
  output: z.string(),
});

/**
 * Start one import, or inspect the currently running import.
 * Every import resumes each file from its checkpoint; a full import opens every log file,
 * while a since-last-day import opens only the files changed since the last imported day.
 */
export const usageImport = defineRpc({
  name: 'usage.import',
  // The kind applies only when starting; an import without one is full.
  input: z.object({ start: z.boolean(), kind: z.enum(IMPORT_KINDS).optional() }),
  output: z.object({
    state: z.enum(['idle', 'running', 'complete', 'error']),
    completedAt: z.number().optional(),
    progress: z.string().optional(),
    // Kind of the import that is running or last ran on this host.
    kind: z.enum(IMPORT_KINDS).optional(),
  }),
});

/** Render an annual or arbitrary-period report from the same usage store. */
export const usageWrapped = defineRpc({
  name: 'usage.wrapped',
  input: reportQuery.extend({ requestId: z.string().max(64).optional() }),
  output: z.object({
    state: z.enum(['running', 'complete', 'error']),
    report: z.object({
    id: z.string().optional(),
    overview: overview.extend({ start: z.string(), end: z.string() }),
    longest_streak_days: z.number(),
    visibility: z.enum(['public', 'private']),
    months: wrappedSeries,
    models: wrappedSeries,
    leading_models_by_month: z.array(z.object({ month: z.string(), model: z.string(), tokens: z.number() })).optional(),
    milestones: z.array(z.object({ date: z.string(), title: z.string() })).optional(),
    projects: wrappedSeries.optional(),
    peak_day: z.object({ key: z.string(), total: z.number() }).nullable(),
    peak_week: z.object({ key: z.string(), total: z.number() }).nullable(),
    peak_month: z.object({ key: z.string(), total: z.number() }).nullable(),
    longest_observed_session_span: z.object({ seconds: z.number() }).nullable().optional(),
    pricing: z.object({
      estimated_cost: z.string().nullable(), estimated_cache_savings: z.string().nullable(),
      currency: z.string().optional(), exchange_rate_date: z.string().optional(),
    }).optional(),
    }).optional(),
  }),
});

/** List the models and local calendar years that the dashboard filters can choose from. */
export const usageFilterOptions = defineRpc({
  name: 'usage.filter-options',
  input: z.object({}),
  output: z.object({ models: z.array(z.string()), years: z.array(z.number().int()) }),
});

const savedReportList = z.object({
  reports: z.array(z.object({
    id: z.string(), start: z.string(), end: z.string(), visibility: z.enum(['public', 'private']),
  })),
});

/** List the reports already saved on the selected host. */
export const savedReports = defineRpc({ name: 'usage.saved-reports', input: z.object({}), output: savedReportList });

/** Delete one saved report and return the reports that remain. */
export const deleteSavedReport = defineRpc({
  name: 'usage.delete-saved-report',
  input: z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: savedReportList,
});

/** Serialize a Wrapped report to a standalone document. */
export const wrappedExport = defineRpc({
  name: 'usage.wrapped-export',
  input: reportQuery.extend({ format: z.enum(['json', 'html']), language: z.enum(REPORT_LANGUAGES).optional() }),
  output: z.string(),
});

/** The host validates these options before invoking the CLI. */
export type UsageQuery = RpcInput<typeof usageSummary>;

/** The host validates the year, date range and publication flag. */
export type ReportQuery = RpcInput<typeof usageWrapped>;
