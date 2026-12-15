'use strict';

const fs = require('fs');
const path = require('path');

// The question-assist mod writes one JSON line per question asked to the user under the
// project's .agents/question-assist/log/, one file per session and day
// ("2026-10-05-e3cd3871.jsonl"), so a reverse name sort puts the newest days
// first. A line is written when the question is asked (status "open") and
// rewritten in place once it is answered. Older mods wrote to .ai-work/QaLog/
// and then to the legacy .claude/question-assist/log/, which are still read;
// listed oldest first, so a question in several is taken from the current folder.
const QA_LOG_DIRS = [
    path.join('.ai-work', 'QaLog'),
    path.join('.agents', 'workflow', 'qa-log'),
    path.join('.claude', 'question-assist', 'log'), // legacy
    path.join('.agents', 'question-assist', 'log'),
];
// The Q&A view lists the whole history, so the caps only guard against a runaway log.
const QA_LOG_FILES = 1000;
const QA_LOG_RECORDS = 5000;
// The answer typed under the dialog's "Other"; the mod stores it under this key.
const QA_FREEFORM_KEY = '(自由記述)';
// An "open" line older than this belongs to a session that ended without an
// answer; it is shown as abandoned, not as waiting.
const QA_OPEN_TTL_MS = 6 * 60 * 60 * 1000;

/** Read the Q&A log of one workspace root, newest question first. */
function readQaLog(workspaceRoot, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    // Keyed by question id, so the current folder's copy replaces an older one.
    const byId = new Map();
    let presentDir = null;
    QA_LOG_DIRS.forEach((relative) => {
        const dir = path.join(workspaceRoot, relative);
        let names;
        try {
            names = fs.readdirSync(dir)
                .filter((name) => name.toLowerCase().endsWith('.jsonl'))
                .sort()
                .reverse()
                .slice(0, QA_LOG_FILES);
        } catch (error) {
            return;
        }
        presentDir = dir;
        readQaLogFiles(dir, names, workspaceRoot, now).forEach((record) => byId.set(record.id, record));
    });
    if (presentDir === null) {
        return { present: false, records: [], open: 0 };
    }

    const records = Array.from(byId.values());
    records.sort((left, right) => right.askedMs - left.askedMs);
    const kept = records.slice(0, QA_LOG_RECORDS);
    return {
        present: true,
        dir: presentDir,
        records: kept,
        open: kept.filter((record) => record.status === 'open').length,
    };
}

/** The records of the given log files in one folder, in file order. */
function readQaLogFiles(dir, names, workspaceRoot, now) {
    const records = [];
    names.forEach((name) => {
        const file = path.join(dir, name);
        let lines;
        try {
            lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        } catch (error) {
            return;
        }
        lines.forEach((line, index) => {
            if (!line.trim()) {
                return;
            }
            let record;
            try {
                record = JSON.parse(line);
            } catch (error) {
                return;
            }
            if (!record || record.version !== 1 || !Array.isArray(record.questions)) {
                return;
            }

            const askedMs = Date.parse(record.askedAt) || 0;
            const answers = record.answers && typeof record.answers === 'object' ? record.answers : {};
            let status = record.status;
            if (status === 'open' && now - askedMs > QA_OPEN_TTL_MS) {
                status = 'stale';
            }
            records.push({
                id: String(record.id || ''),
                status: status,
                kind: record.kind === 'approval' ? 'approval' : 'decision',
                feature: typeof record.feature === 'string' ? record.feature : '',
                askedMs: askedMs,
                sessionId: typeof record.sessionId === 'string' ? record.sessionId : '',
                lastPrompt: typeof record.lastPrompt === 'string' ? record.lastPrompt : '',
                // The tail of what Claude wrote just before asking; empty in logs older than it.
                lead: typeof record.lead === 'string' ? record.lead : '',
                questions: record.questions.map((question) => ({
                    header: String(question.header || ''),
                    question: String(question.question || ''),
                    multiSelect: question.multiSelect === true,
                    options: (Array.isArray(question.options) ? question.options : []).map((option) => ({
                        label: String(option.label || ''),
                        description: String(option.description || ''),
                    })),
                    answer: typeof answers[question.question] === 'string' ? answers[question.question] : undefined,
                })),
                freeform: typeof answers[QA_FREEFORM_KEY] === 'string' ? answers[QA_FREEFORM_KEY] : undefined,
                // Kept only when someone pressed the explain button for it.
                explanation: typeof record.explanation === 'string' ? record.explanation : '',
                // Questions the person typed to the small model about it, with the replies.
                followUps: (Array.isArray(record.followUps) ? record.followUps : [])
                    .filter((followUp) => followUp && typeof followUp.question === 'string')
                    .map((followUp) => ({
                        question: followUp.question,
                        reply: typeof followUp.reply === 'string' ? followUp.reply : '',
                        askedAt: typeof followUp.askedAt === 'string' ? followUp.askedAt : '',
                        // The model that answered; absent in lines older than the field.
                        ...(typeof followUp.model === 'string' && followUp.model !== '' ?
                            { model: followUp.model } :
                            {}),
                    })),
                // The log stores project-relative paths and 1-based lines; the
                // panel opens absolute paths at 0-based lines.
                references: (Array.isArray(record.references) ? record.references : []).map((reference) => ({
                    id: String(reference.id || ''),
                    kind: String(reference.kind || ''),
                    title: String(reference.title || ''),
                    file: reference.file ? path.join(workspaceRoot, reference.file) : '',
                    line: reference.line > 0 ? reference.line - 1 : -1,
                })),
                file: file,
                line: index,
            });
        });
    });

    return records;
}

module.exports = { QA_LOG_DIRS, readQaLog };
