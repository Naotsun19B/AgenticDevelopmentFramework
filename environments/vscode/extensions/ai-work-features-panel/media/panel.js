'use strict';

// Columns are the sections (Tasks / Checks / Decisions / Behavior); rows are the
// features found under .ai-work/Features. Expanding a cell grows that feature's
// row only.

(function () {
    const vscode = acquireVsCodeApi();
    const content = document.getElementById('content');
    const subtitle = document.getElementById('subtitle');

    // One accent per section column.
    const ACCENTS = [
        'var(--vscode-charts-green)',
        'var(--vscode-charts-purple)',
        'var(--vscode-charts-blue)',
        'var(--vscode-charts-orange)',
        'var(--vscode-charts-red)',
        'var(--vscode-charts-yellow)',
    ];

    // Behavior has no column of its own: the feature name in the row header is
    // the link to Behavior.html/md when it exists.
    const SECTIONS = [
        { key: 'tasks', label: 'Tasks' },
        { key: 'checks', label: 'Checks' },
        { key: 'decisions', label: 'Decisions' },
    ];

    const restored = vscode.getState() || {};
    const expanded = new Set(restored.expanded || []);
    const VIEWS = ['grid', 'attention', 'order', 'qa'];
    let view = VIEWS.indexOf(restored.view) >= 0 ? restored.view : 'grid';
    // The feature the Q&A view is narrowed to; null shows every feature.
    let qaFeature = typeof restored.qaFeature === 'string' ? restored.qaFeature : null;
    // Words the Q&A view is narrowed to; every one must appear in a question.
    let qaQuery = typeof restored.qaQuery === 'string' ? restored.qaQuery : '';
    let data = null;
    // Features whose documents changed since the previous payload; their row
    // headers flash once on the next render.
    let prevMtimes = null;
    let flashSet = new Set();

    function saveState() {
        vscode.setState({ expanded: Array.from(expanded), view: view, qaFeature: qaFeature, qaQuery: qaQuery });
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) {
            node.className = className;
        }
        if (text !== undefined && text !== null) {
            node.textContent = String(text);
        }
        return node;
    }

    // Progress is measured against `inScope`, not `total`: an item ruled 対象外 is a
    // settled decision rather than outstanding work (round-model.md), and its
    // checkbox deliberately stays `- [ ]` because it was never actually done. Left
    // in the denominator it would hold every ratio one short of full for good.
    // `total` still counts it, so the ⊘ pill can say how many there were.
    function ratio(unit) {
        if (unit.inScope > 0) {
            return Math.round((unit.done / unit.inScope) * 100);
        }
        // Nothing left to do: finished if there were items at all, empty if not.
        return unit.total > 0 ? 100 : 0;
    }

    function bar(unit) {
        const value = ratio(unit);
        const wrap = el('div', 'bar' + (value === 0 ? ' zero' : value >= 100 ? '' : ' part'));
        const fill = el('span');
        // Keep a sliver visible at 0% so the row still reads as a progress bar.
        fill.style.width = (value === 0 ? 2 : value) + '%';
        wrap.appendChild(fill);
        return wrap;
    }

    function openDocument(file, line) {
        vscode.postMessage({ type: 'openDocument', file: file, line: line });
    }

    function bindItem(li, file, line) {
        li.addEventListener('click', () => openDocument(file, line));
    }

    function checklistCell(section, feature, sectionKey) {
        const cell = el('div', 'cell');
        if (!section.present) {
            cell.className = 'cell empty';
            cell.textContent = '—';
            return cell;
        }
        if (section.error) {
            cell.className = 'cell empty';
            cell.textContent = 'Failed to read ' + section.source + ': ' + section.error;
            return cell;
        }

        const key = feature.dir + '|' + sectionKey;
        const isOpen = expanded.has(key);

        const summary = el('button', 'summary');
        summary.type = 'button';
        const line = el('div', 'line');
        line.appendChild(el('span', 'chev', isOpen ? '▼' : '▶'));

        if (section.kind === 'countOnly') {
            line.appendChild(el('span', 'num', section.total + ' items'));
            line.appendChild(el('span', 'pct', 'no checkboxes'));
            summary.appendChild(line);
        } else {
            line.appendChild(el('span', 'num', section.done + ' / ' + section.inScope));
            line.appendChild(el('span', 'pct', ratio(section) + '%'));
            if (section.fail > 0) {
                line.appendChild(el('span', 'pill err', '✗ ' + section.fail));
            }
            if (section.held > 0) {
                line.appendChild(el('span', 'pill warn', '⏸ ' + section.held));
            }
            if (section.manual > 0) {
                line.appendChild(el('span', 'pill manual', '👤 ' + section.manual));
            }
            if (section.skipped > 0) {
                line.appendChild(el('span', 'pill skipped', '⊘ ' + section.skipped));
            }
            summary.appendChild(line);
            summary.appendChild(bar(section));

            // Tasks: one segment per phase, plus the gate tally, without expanding.
            if (sectionKey === 'tasks' && section.groups.length > 1) {
                const strip = el('div', 'phasestrip');
                section.groups.forEach((group) => {
                    const seg = el('span',
                        group.done >= group.inScope ? 'seg done' : group.done > 0 ? 'seg part' : 'seg');
                    seg.title = group.title + ' (' + group.done + '/' + group.inScope
                        + (group.skipped > 0 ? ', ⊘' + group.skipped : '') + ')';
                    strip.appendChild(seg);
                });
                summary.appendChild(strip);
            }
            if (sectionKey === 'tasks' && section.gates && section.gates.total > 0) {
                const gates = el('div', 'sub', 'Gates ' + section.gates.done + ' / ' + section.gates.total);
                gates.style.marginTop = '3px';
                summary.appendChild(gates);
            }
        }

        if (section.legacy) {
            const note = el('div', 'sub', 'Counted from ' + section.source);
            note.style.marginTop = '3px';
            summary.appendChild(note);
        }

        summary.addEventListener('click', () => {
            if (expanded.has(key)) {
                expanded.delete(key);
            } else {
                expanded.add(key);
            }
            saveState();
            render();
        });
        cell.appendChild(summary);

        if (!isOpen) {
            return cell;
        }

        const body = el('div', 'body');
        body.dataset.key = key;
        section.groups.forEach((group) => {
            const grp = el('div', 'grp');
            const head = el('div', 'grp-h');
            head.appendChild(el('b', null, group.title));
            head.appendChild(el('span', 'n', section.kind === 'countOnly'
                ? String(group.total)
                : group.done + '/' + group.inScope));
            grp.appendChild(head);

            if (section.kind !== 'countOnly') {
                const mini = el('div', 'minibar');
                const fill = el('span');
                fill.style.width = ratio(group) + '%';
                mini.appendChild(fill);
                grp.appendChild(mini);
            }

            const list = el('ul', 'items');
            group.items.forEach((item) => {
                const li = el('li', item.state);
                const mark = item.state === 'done' ? '✔'
                    : item.state === 'held' ? '⏸'
                    : item.state === 'skipped' ? '⊘'
                    : '☐';
                li.appendChild(el('span', 'bx', section.kind === 'countOnly' ? '·' : mark));
                if (item.id) {
                    li.appendChild(el('span', 'id', item.id));
                }
                li.appendChild(el('span', 'tx', item.text));
                li.title = (item.id ? item.id + ': ' : '') + item.text;
                bindItem(li, section.file, item.line);
                list.appendChild(li);
            });
            grp.appendChild(list);
            body.appendChild(grp);
        });
        cell.appendChild(body);
        return cell;
    }

    function decisionsCell(section, feature) {
        const cell = el('div', 'cell');
        if (!section.present) {
            cell.className = 'cell empty';
            cell.textContent = '—';
            return cell;
        }

        const key = feature.dir + '|decisions';
        const isOpen = expanded.has(key);

        const summary = el('button', 'summary');
        summary.type = 'button';
        const line = el('div', 'line');
        line.appendChild(el('span', 'chev', isOpen ? '▼' : '▶'));
        line.appendChild(el('span', 'pill', section.total + ' total'));
        line.appendChild(el('span', 'pill' + (section.held > 0 ? ' warn' : ''), 'Needs review ' + section.held));
        summary.appendChild(line);
        summary.addEventListener('click', () => {
            if (expanded.has(key)) {
                expanded.delete(key);
            } else {
                expanded.add(key);
            }
            saveState();
            render();
        });
        cell.appendChild(summary);

        if (!isOpen) {
            return cell;
        }

        const body = el('div', 'body');
        body.dataset.key = key;
        const list = el('ul', 'decs');
        // File order (DEC-001 first), matching how Tasks / Checks list their items.
        section.entries.forEach((entry) => {
            const li = el('li', entry.held ? 'held' : '');
            li.appendChild(el('span', 'id', entry.id));
            li.appendChild(el('span', 'tx', entry.title));
            li.appendChild(el('span', 'st', entry.held ? '⏸ ' + entry.status : entry.status));
            li.title = entry.id + ': ' + entry.title + ' (' + entry.status + ')';
            bindItem(li, section.file, entry.line);
            list.appendChild(li);
        });
        body.appendChild(list);
        cell.appendChild(body);
        return cell;
    }

    function commandForBadge(badge, feature, rootData) {
        const arg = badge.target === 'dir'
            ? '"' + feature.dir + '"'
            : '"' + rootData.root + '" ' + feature.name;
        return '/workflow:' + badge.skill + ' ' + arg;
    }

    function rowHead(feature, rootData) {
        const head = el('div', 'rowhd' + (flashSet.has(feature.dir) ? ' flash' : ''));
        const behavior = feature.behavior;
        const name = el('div', 'fname' + (behavior.present ? ' link' : ''), feature.name);
        if (behavior.present) {
            name.title = behavior.file;
            name.addEventListener('click', () => {
                vscode.postMessage({ type: 'openBehavior', file: behavior.file, isHtml: behavior.isHtml });
            });
        }
        head.appendChild(name);

        const bits = [];
        // Full is the default route and goes unlabelled (workflow lib/routes.md).
        if (feature.route === 'lite') {
            bits.push('Lite');
        } else if (feature.route === 'direct') {
            bits.push('Direct');
        }
        if (feature.stage) {
            bits.push(feature.stage);
        }
        if (behavior.present && !behavior.isHtml) {
            bits.push('Behavior HTML not generated');
        }
        if (feature.legacy) {
            bits.push('Legacy format');
        }
        if (feature.mtime) {
            bits.push('Updated ' + new Date(feature.mtime).toLocaleDateString('en-US', {
                month: '2-digit',
                day: '2-digit',
            }));
        }
        head.appendChild(el('div', 'sub', bits.join(' ・ ')));

        // The questions Claude asked about this feature, from the question-assist log.
        const asked = qaRecords(rootData).filter((record) => record.feature === feature.name);
        if (asked.length > 0) {
            const link = el('div', 'sub qa-link', 'Q&A ' + asked.length);
            link.title = 'Show the questions and answers for this feature in the Q&A tab';
            link.addEventListener('click', () => {
                showQa(feature.name);
            });
            head.appendChild(link);
        }

        // One badge per workflow skill whose call condition is currently met;
        // several at once are normal (e.g. implement + plan-checks).
        if (feature.badges && feature.badges.length > 0) {
            const row = el('div', 'nextrow');
            feature.badges.forEach((badge) => {
                const command = commandForBadge(badge, feature, rootData);
                const next = el('button', 'next');
                next.type = 'button';
                next.appendChild(el('span', null, '→ ' + badge.skill));
                next.title = 'Click to copy: ' + command;
                next.addEventListener('click', () => {
                    vscode.postMessage({ type: 'copyCommand', text: command });
                });
                row.appendChild(next);
            });
            head.appendChild(row);
        }
        return head;
    }

    function sectionTotals(features, key) {
        if (key === 'decisions') {
            let total = 0;
            let held = 0;
            features.forEach((feature) => {
                if (feature.decisions.present) {
                    total += feature.decisions.total;
                    held += feature.decisions.held;
                }
            });
            return total === 0 ? '' : total + ' / needs review ' + held;
        }
        let done = 0;
        let total = 0;
        features.forEach((feature) => {
            const section = feature[key];
            if (section.present && section.kind === 'checklist') {
                done += section.done;
                // inScope, so the column header agrees with the rows under it.
                total += section.inScope;
            }
        });
        return total === 0 ? '' : done + ' / ' + total;
    }

    function renderRoot(rootData, index) {
        const wrap = el('div', 'root');
        if (data.roots.length > 1) {
            wrap.appendChild(el('h2', null, rootData.name));
        }

        if (rootData.features.length === 0) {
            wrap.appendChild(el('div', 'notice', 'No feature directories in .ai-work/Features/.'));
            return wrap;
        }

        const grid = el('div', 'grid');
        // The track carries the whole width of a column; no cell inside it is
        // narrower, so the columns stay flush against each other.
        grid.style.gridTemplateColumns = 'minmax(150px, 240px) repeat(' +
            SECTIONS.length + ', minmax(200px, 1fr))';

        grid.appendChild(el('div', 'corner', 'Feature'));
        SECTIONS.forEach((section, column) => {
            const head = el('div', 'colhd');
            head.style.setProperty('--accent', ACCENTS[column % ACCENTS.length]);
            head.appendChild(el('span', 'label', section.label));
            const totals = sectionTotals(rootData.features, section.key);
            if (totals) {
                head.appendChild(el('span', 'sub', totals));
            }
            grid.appendChild(head);
        });

        rootData.features.forEach((feature) => {
            grid.appendChild(rowHead(feature, rootData));
            SECTIONS.forEach((section) => {
                const cell = section.key === 'decisions'
                    ? decisionsCell(feature.decisions, feature)
                    : checklistCell(feature[section.key], feature, section.key);
                // A narrow host stacks the cells and has no column header to read.
                cell.dataset.section = section.label;
                grid.appendChild(cell);
            });
        });

        wrap.appendChild(grid);
        return wrap;
    }

    // ---- knowledge strip (DecisionsTbd + Backlog + ADRs) ----

    function ledgerItem(ledger, caption) {
        const parts = [];
        if (ledger.p0 > 0) { parts.push('P0 ' + ledger.p0); }
        if (ledger.p1 > 0) { parts.push('P1 ' + ledger.p1); }
        if (ledger.p2 > 0) { parts.push('P2 ' + ledger.p2); }
        if (ledger.p3 > 0) { parts.push('P3 ' + ledger.p3); }
        const label = caption + ledger.total + (parts.length ? ' (' + parts.join(' / ') + ')' : '');
        const link = el('span', 'kitem' + (ledger.p0 > 0 ? ' warn' : ''), label);
        link.title = ledger.file;
        link.addEventListener('click', () => openDocument(ledger.file));
        return link;
    }

    function knowledgeStrip(rootData, showName) {
        const knowledge = rootData.knowledge;
        const backlog = knowledge && knowledge.backlog ? knowledge.backlog : { present: false };
        if (!knowledge || (!knowledge.tbd.present && !backlog.present && !knowledge.adr.present)) {
            return null;
        }
        const strip = el('div', 'kstrip');
        if (showName) {
            strip.appendChild(el('span', 'kname', rootData.name));
        }
        if (knowledge.tbd.present) {
            strip.appendChild(ledgerItem(knowledge.tbd, 'Open D: '));
        }
        if (backlog.present) {
            strip.appendChild(ledgerItem(backlog, 'Not started B: '));
        }
        if (knowledge.adr.present) {
            const adr = knowledge.adr;
            const link = el('span', 'kitem', 'ADR: ' + adr.count + ' ・ latest ' + adr.latestName);
            link.title = adr.latestFile;
            link.addEventListener('click', () => openDocument(adr.latestFile));
            strip.appendChild(link);
        }
        return strip;
    }

    // ---- attention view (held decisions + failing / waiting checks) ----

    function attentionRows(rootData) {
        const rows = [];
        rootData.features.forEach((feature) => {
            if (feature.decisions.present) {
                feature.decisions.entries.forEach((entry) => {
                    if (entry.held) {
                        rows.push({
                            feature: feature.name, kind: '⏸ On hold', cls: 'held',
                            id: entry.id, text: entry.title, detail: entry.detail,
                            key: feature.dir + '|decisions|' + entry.line,
                            file: feature.decisions.file, line: entry.line,
                        });
                    }
                });
            }
            ['tasks', 'checks'].forEach((key) => {
                const section = feature[key];
                if (!section.present || section.kind !== 'checklist') {
                    return;
                }
                section.groups.forEach((group) => {
                    group.items.forEach((item) => {
                        // 'skipped' (対象外) is deliberately absent: it is a
                        // decision the user already made, so re-surfacing it here
                        // would keep asking about settled work. Do not "fix" this
                        // by adding it — see round-model.md 「自律判断の境界」.
                        if (item.state === 'fail' || item.state === 'manual' || item.state === 'held') {
                            rows.push({
                                feature: feature.name,
                                kind: item.state === 'fail' ? '✗ Fail' : item.state === 'manual' ? '👤 Manual check' : '⏸ On hold',
                                cls: item.state,
                                id: item.id, text: item.text, detail: item.detail,
                                key: feature.dir + '|' + key + '|' + item.line,
                                file: section.file, line: item.line,
                            });
                        }
                    });
                });
            });
        });
        return rows;
    }

    function attentionCount() {
        if (!data) {
            return 0;
        }
        return data.roots.reduce((sum, root) => sum + attentionRows(root).length, 0);
    }

    function renderAttention(rootData) {
        const wrap = el('div', 'root');
        if (data.roots.length > 1) {
            wrap.appendChild(el('h2', null, rootData.name));
        }
        const rows = attentionRows(rootData);
        if (rows.length === 0) {
            wrap.appendChild(el('div', 'notice', 'Nothing is waiting for a human decision.'));
            return wrap;
        }
        const list = el('ul', 'attn');
        let lastFeature = null;
        rows.forEach((row) => {
            if (row.feature !== lastFeature) {
                lastFeature = row.feature;
                list.appendChild(el('li', 'attn-h', row.feature));
            }
            const li = el('li', 'attn-i ' + row.cls);
            li.appendChild(el('span', 'kind', row.kind));
            if (row.id) {
                li.appendChild(el('span', 'id', row.id));
            }
            li.appendChild(el('span', 'tx', row.text));
            li.title = (row.id ? row.id + ': ' : '') + row.text;
            bindItem(li, row.file, row.line);
            list.appendChild(li);
        });
        wrap.appendChild(list);
        return wrap;
    }

    // ---- work order view: .ai-work/Knowledge/WorkOrder.md ----
    // The parser derives the next steps the way workflow's `decisions_registry.py
    // work-order` does; this view only draws them. Reordering stays with
    // /workflow:plan-work-order, so nothing here writes the file.

    function workOrderOf(rootData) {
        return rootData.workOrder && rootData.workOrder.present ? rootData.workOrder : null;
    }

    function unplacedCount() {
        if (!data) {
            return 0;
        }
        return data.roots.reduce((sum, root) => {
            const order = workOrderOf(root);
            return sum + (order ? order.unplaced.length : 0);
        }, 0);
    }

    // One chip per ID the line owns; a closed ID reads as done, an ID neither
    // registry knows is the audit's error and is shown as one.
    function workOrderIds(ids) {
        const row = el('span', 'wo-ids');
        ids.forEach((id) => {
            const chip = el('span', 'id wo-id ' + id.state, id.id);
            chip.title = id.state === 'closed' ? 'Closed item'
                : id.state === 'unknown' ? 'ID found in neither the ledger nor the archive'
                : id.title;
            row.appendChild(chip);
        });
        return row;
    }

    // A line written as bare IDs borrows the open entry's ledger title.
    function workOrderText(entry) {
        if (entry.text) {
            return entry.text;
        }
        const titled = entry.ids.find((id) => id.title);
        return titled ? titled.title : '';
    }

    function copyButton(command) {
        const button = el('button', 'next', '→ ' + command);
        button.type = 'button';
        button.title = 'Click to copy: ' + command;
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            vscode.postMessage({ type: 'copyCommand', text: command });
        });
        return button;
    }

    function workOrderNext(order) {
        const box = el('div', 'wo-next');
        const steps = [];
        order.stages.forEach((stage) => {
            stage.steps.forEach((step) => {
                if (step.isNext) {
                    steps.push({ stage: stage, step: step });
                }
            });
        });
        const head = el('div', 'wo-next-h');
        head.appendChild(el('b', null, 'Next steps'));
        if (order.currentStage !== null) {
            head.appendChild(el('span', 'sub', order.currentStage));
        }
        box.appendChild(head);
        if (steps.length === 0) {
            box.appendChild(el('div', 'sub', 'Every stage of the work order is done.'));
            return box;
        }
        const list = el('ul', 'wo-list');
        steps.forEach((entry) => {
            const step = entry.step;
            const li = el('li', 'wo-step');
            li.appendChild(workOrderIds(step.ids));
            li.appendChild(el('span', 'tx', workOrderText(step)));
            if (step.parallel) {
                li.appendChild(el('span', 'tag', 'Parallel OK'));
            }
            if (step.feature) {
                const tag = el('span', 'tag wo-doing', 'In progress');
                tag.title = '.ai-work/Features/' + step.feature;
                li.appendChild(tag);
            } else if (step.command) {
                li.appendChild(copyButton(step.command));
            } else {
                li.appendChild(el('span', 'sub', 'Tick by hand when done'));
            }
            li.title = workOrderText(step);
            li.addEventListener('click', () => openDocument(order.file, step.line));
            list.appendChild(li);
        });
        box.appendChild(list);
        return box;
    }

    function workOrderStage(order, stage, rootData) {
        const grp = el('div', 'grp wo-stage');
        const isDone = stage.total > 0 && stage.ticked >= stage.total;
        // A finished stage starts folded; the stored key flips the default either way.
        const key = rootData.root + '|order|' + stage.title;
        const isOpen = isDone ? expanded.has(key) : !expanded.has(key);

        const head = el('button', 'summary grp-h');
        head.type = 'button';
        head.appendChild(el('span', 'chev', isOpen ? '▼' : '▶'));
        head.appendChild(el('b', null, stage.title || '(untitled stage)'));
        if (stage.title === order.currentStage) {
            head.appendChild(el('span', 'pill warn', 'Current'));
        }
        head.appendChild(el('span', 'n', stage.ticked + '/' + stage.total));
        head.addEventListener('click', () => {
            if (expanded.has(key)) {
                expanded.delete(key);
            } else {
                expanded.add(key);
            }
            saveState();
            render();
        });
        grp.appendChild(head);

        const mini = el('div', 'minibar');
        const fill = el('span');
        fill.style.width = (stage.total > 0 ? Math.round((stage.ticked / stage.total) * 100) : 0) + '%';
        mini.appendChild(fill);
        grp.appendChild(mini);

        if (!isOpen) {
            return grp;
        }
        const list = el('ul', 'items');
        stage.steps.forEach((step) => {
            const li = el('li', (step.checked ? 'done' : 'todo') + (step.isNext ? ' wo-current' : ''));
            li.appendChild(el('span', 'bx', step.checked ? '✔' : '☐'));
            if (step.ids.length > 0) {
                li.appendChild(workOrderIds(step.ids));
            }
            li.appendChild(el('span', 'tx', workOrderText(step)));
            if (step.parallel && !step.checked) {
                li.appendChild(el('span', 'tag', 'Parallel OK'));
            }
            if (step.feature && !step.checked) {
                li.appendChild(el('span', 'tag wo-doing', 'In progress'));
            }
            li.title = workOrderText(step);
            li.addEventListener('click', () => openDocument(order.file, step.line));
            list.appendChild(li);
        });
        grp.appendChild(list);
        if (stage.condition) {
            grp.appendChild(el('div', 'sub wo-cond', 'To move on: ' + stage.condition));
        }
        return grp;
    }

    function workOrderAside(order, title, entries, emptyText) {
        const grp = el('div', 'grp wo-stage');
        const head = el('div', 'grp-h');
        head.appendChild(el('b', null, title));
        head.appendChild(el('span', 'n', String(entries.length)));
        grp.appendChild(head);
        if (entries.length === 0) {
            grp.appendChild(el('div', 'sub', emptyText));
            return grp;
        }
        const list = el('ul', 'items');
        entries.forEach((entry) => {
            const li = el('li', 'todo');
            li.appendChild(workOrderIds(entry.ids));
            li.appendChild(el('span', 'tx', workOrderText(entry)));
            if (entry.note) {
                li.appendChild(el('span', 'sub wo-note', entry.note));
            }
            li.title = workOrderText(entry) + (entry.note ? '\n' + entry.note : '');
            li.addEventListener('click', () => openDocument(order.file, entry.line));
            list.appendChild(li);
        });
        grp.appendChild(list);
        return grp;
    }

    function renderWorkOrder(rootData) {
        const wrap = el('div', 'root');
        if (data.roots.length > 1) {
            wrap.appendChild(el('h2', null, rootData.name));
        }
        const order = workOrderOf(rootData);
        if (!order) {
            wrap.appendChild(el('div', 'notice',
                'No .ai-work/Knowledge/WorkOrder.md. Order the D-### / B-### items with /workflow:plan-work-order and the work order shows up here.'));
            return wrap;
        }
        const body = el('div', 'wo');
        body.appendChild(workOrderNext(order));
        if (order.stages.length === 0) {
            body.appendChild(el('div', 'notice', 'The work order section has no stages.'));
        }
        order.stages.forEach((stage) => body.appendChild(workOrderStage(order, stage, rootData)));
        body.appendChild(workOrderAside(order, 'Unplaced', order.unplaced,
            'Every item has a place.'));
        if (order.outside.length > 0) {
            body.appendChild(workOrderAside(order, 'Outside the order', order.outside, ''));
        }
        const footer = el('div', 'sub wo-footer');
        const link = el('span', 'kitem', 'Open WorkOrder.md');
        link.addEventListener('click', () => openDocument(order.file));
        footer.appendChild(link);
        footer.appendChild(el('span', null, ' ・ to reorder: '));
        footer.appendChild(copyButton('/workflow:plan-work-order'));
        body.appendChild(footer);
        wrap.appendChild(body);
        return wrap;
    }

    // ---- Q&A view: every session's questions, from the question-assist log ----
    // The question-assist mod's pane shows a question while its dialog waits; this
    // view is the project's record of what was asked and answered, read from the
    // log files, with no session needed.

    // The most questions one root draws; the rest are reached by narrowing.
    const QA_ROWS = 200;

    const QA_STATUS = {
        open: { label: 'Awaiting answer', cls: 'warn' },
        answered: { label: 'Answered', cls: '' },
        cancelled: { label: 'Cancelled', cls: 'skipped' },
        stale: { label: 'Ended unanswered', cls: 'skipped' },
    };

    // Redraws the Q&A lists alone, so typing in the search box keeps its focus.
    let qaListFillers = [];

    function qaRecords(rootData) {
        return rootData.qa && rootData.qa.present ? rootData.qa.records : [];
    }

    // Opens the Q&A view on one feature, or on every feature when null. Going to a
    // feature starts from all of its questions, so an earlier search is dropped.
    function showQa(feature) {
        view = 'qa';
        qaFeature = feature;
        if (feature !== null) {
            qaQuery = '';
        }
        saveState();
        render();
    }

    function qaTime(ms) {
        return new Date(ms).toLocaleString('ja-JP', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        });
    }

    // Everything a search looks through for one question, lower-cased.
    function qaSearchText(record) {
        const parts = [record.feature, record.lastPrompt, record.explanation || '', record.freeform || ''];
        (record.followUps || []).forEach((followUp) => parts.push(followUp.question, followUp.reply));
        record.questions.forEach((question) => {
            parts.push(question.header, question.question, question.answer || '');
            question.options.forEach((option) => parts.push(option.label, option.description));
        });
        record.references.forEach((reference) => parts.push(reference.id, reference.title));
        return parts.join('\n').toLowerCase();
    }

    function qaMatches(record, terms) {
        if (qaFeature !== null && record.feature !== qaFeature) {
            return false;
        }
        if (terms.length === 0) {
            return true;
        }
        const text = qaSearchText(record);
        return terms.every((term) => text.indexOf(term) >= 0);
    }

    function referenceChips(references) {
        const row = el('div', 'qa-refs');
        references.forEach((reference) => {
            const chip = el('span', 'qa-ref' + (reference.kind === 'feature' ? ' feature' : ''), reference.id);
            chip.title = reference.title + (reference.file ? '\n' + reference.file : '');
            chip.addEventListener('click', (event) => {
                event.stopPropagation();
                if (reference.kind === 'feature') {
                    showQa(reference.id);
                } else if (reference.file) {
                    openDocument(reference.file, reference.line);
                }
            });
            row.appendChild(chip);
        });
        return row;
    }

    function qaItem(record) {
        const li = el('li', 'qa-item ' + record.status);
        const head = el('div', 'qa-head');
        const status = QA_STATUS[record.status] || QA_STATUS.answered;
        head.appendChild(el('span', 'pill' + (status.cls ? ' ' + status.cls : ''), status.label));
        head.appendChild(el('span', 'tag', record.kind === 'approval' ? 'Approval' : 'Decision'));
        head.appendChild(el('span', 'sub', qaTime(record.askedMs)));
        li.appendChild(head);

        record.questions.forEach((question) => {
            li.appendChild(el('div', 'qa-q', (question.header ? '[' + question.header + '] ' : '') + question.question));
            if (question.answer !== undefined) {
                li.appendChild(el('div', 'qa-a', '→ ' + question.answer));
            }
        });
        if (record.freeform !== undefined) {
            li.appendChild(el('div', 'qa-a', '→ ' + record.freeform));
        }
        if (record.references.length > 0) {
            li.appendChild(referenceChips(record.references));
        }
        if (record.explanation) {
            const details = el('details', 'qa-explain');
            details.appendChild(el('summary', null, 'AI explanation'));
            details.appendChild(el('div', 'qa-explain-body', record.explanation));
            // Opening the explanation must not also open the log line.
            details.addEventListener('click', (event) => event.stopPropagation());
            li.appendChild(details);
        }
        if (record.followUps && record.followUps.length > 0) {
            const details = el('details', 'qa-explain');
            details.appendChild(el('summary', null, 'Questions to Haiku (' + record.followUps.length + ')'));
            record.followUps.forEach((followUp) => {
                details.appendChild(el('div', 'qa-follow-up-q', 'Q. ' + followUp.question));
                details.appendChild(el('div', 'qa-explain-body', followUp.reply));
            });
            // Opening the conversation must not also open the log line.
            details.addEventListener('click', (event) => event.stopPropagation());
            li.appendChild(details);
        }

        li.title = 'Options:\n' + record.questions.map((question) => question.options
            .map((option) => '・' + option.label + ' — ' + option.description)
            .join('\n')).join('\n\n') + '\n\nClick to open the line in the Q&A log';
        li.addEventListener('click', () => openDocument(record.file, record.line));
        return li;
    }

    // The search box and the feature filter, once above every root's list.
    function qaFilterBar() {
        const bar = el('div', 'qa-filter');
        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'qa-search';
        search.placeholder = 'Filter by words (space-separated words must all match)';
        search.value = qaQuery;
        search.addEventListener('input', () => {
            qaQuery = search.value;
            saveState();
            qaListFillers.forEach((fill) => fill());
        });
        bar.appendChild(search);
        if (qaFeature !== null) {
            bar.appendChild(el('span', 'qa-feature', 'Feature: ' + qaFeature));
            const clear = el('button', 'qa-clear', '× Clear feature filter');
            clear.type = 'button';
            clear.addEventListener('click', () => showQa(null));
            bar.appendChild(clear);
        }
        return bar;
    }

    function renderQa(rootData) {
        const wrap = el('div', 'root');
        if (data.roots.length > 1) {
            wrap.appendChild(el('h2', null, rootData.name));
        }
        if (!rootData.qa || !rootData.qa.present) {
            wrap.appendChild(el('div', 'notice',
                'No Q&A records yet. The question-assist mod writes them to .claude/question-assist/log/.'));
            return wrap;
        }

        const host = el('div', null);
        const fill = () => {
            host.textContent = '';
            const terms = qaQuery.toLowerCase().split(/\s+/).filter((term) => term !== '');
            const records = qaRecords(rootData).filter((record) => qaMatches(record, terms));
            if (records.length === 0) {
                host.appendChild(el('div', 'notice', 'No matching questions.'));
                return;
            }
            host.appendChild(el('div', 'sub qa-count', records.length + ' questions'));

            // Grouped by feature, groups in the order of their newest question.
            const groups = new Map();
            records.slice(0, QA_ROWS).forEach((record) => {
                const key = record.feature || '';
                if (!groups.has(key)) {
                    groups.set(key, []);
                }
                groups.get(key).push(record);
            });
            const list = el('ul', 'qa');
            groups.forEach((items, feature) => {
                list.appendChild(el('li', 'attn-h', feature || 'No feature identified'));
                items.forEach((record) => list.appendChild(qaItem(record)));
            });
            host.appendChild(list);
            if (records.length > QA_ROWS) {
                host.appendChild(el('div', 'notice',
                    (records.length - QA_ROWS) + ' more. Narrow them down by search or by feature.'));
            }
        };
        fill();
        qaListFillers.push(fill);
        wrap.appendChild(host);
        return wrap;
    }

    function tabsBar() {
        const bar = el('div', 'tabs');
        const attention = attentionCount();
        const unplaced = unplacedCount();
        [
            { key: 'grid', label: 'Features' },
            { key: 'attention', label: 'Needs review' + (attention > 0 ? ' ' + attention : '') },
            { key: 'order', label: 'Work order' + (unplaced > 0 ? ' (unplaced ' + unplaced + ')' : '') },
            { key: 'qa', label: 'Q&A' },
        ].forEach((tab) => {
            const button = el('button', 'tab' + (view === tab.key ? ' on' : ''), tab.label);
            button.type = 'button';
            button.addEventListener('click', () => {
                view = tab.key;
                saveState();
                render();
            });
            bar.appendChild(button);
        });
        return bar;
    }

    function render() {
        // Rebuilding the DOM clamps every scroll offset to 0; capture the panel
        // scroll and each expanded cell's scroll first, and restore them after.
        const scrollTop = content.scrollTop;
        const scrollLeft = content.scrollLeft;
        const bodyScroll = {};
        content.querySelectorAll('.body[data-key]').forEach((body) => {
            if (body.scrollTop > 0) {
                bodyScroll[body.dataset.key] = body.scrollTop;
            }
        });
        // A refresh that lands while the person types in the Q&A search keeps the caret there.
        const searchBox = content.querySelector('.qa-search');
        const isSearchFocused = searchBox !== null && document.activeElement === searchBox;
        const searchCaret = isSearchFocused ? searchBox.selectionStart : 0;

        content.textContent = '';
        if (!data) {
            return;
        }
        if (data.roots.length === 0) {
            subtitle.textContent = '';
            content.appendChild(el('div', 'notice',
                'This workspace has no .ai-work/Features/.'));
            return;
        }
        const count = data.roots.reduce((sum, root) => sum + root.features.length, 0);
        subtitle.textContent = data.roots.map((root) => root.root).join(' / ') + '  —  ' + count + ' features';

        const many = data.roots.length > 1;
        data.roots.forEach((root) => {
            const strip = knowledgeStrip(root, many);
            if (strip) {
                content.appendChild(strip);
            }
        });
        content.appendChild(tabsBar());
        qaListFillers = [];
        if (view === 'qa') {
            content.appendChild(qaFilterBar());
        }
        data.roots.forEach((root, index) => {
            if (view === 'attention') {
                content.appendChild(renderAttention(root));
            } else if (view === 'order') {
                content.appendChild(renderWorkOrder(root));
            } else if (view === 'qa') {
                content.appendChild(renderQa(root));
            } else {
                content.appendChild(renderRoot(root, index));
            }
        });
        // Each flash plays once; a re-render from expanding a cell must not replay it.
        flashSet = new Set();

        content.scrollTop = scrollTop;
        content.scrollLeft = scrollLeft;
        content.querySelectorAll('.body[data-key]').forEach((body) => {
            const saved = bodyScroll[body.dataset.key];
            if (saved) {
                body.scrollTop = saved;
            }
        });
        const newSearchBox = content.querySelector('.qa-search');
        if (isSearchFocused && newSearchBox !== null) {
            newSearchBox.focus();
            newSearchBox.setSelectionRange(searchCaret, searchCaret);
        }
    }

    document.getElementById('reload').addEventListener('click', () => {
        vscode.postMessage({ type: 'refresh' });
    });

    window.addEventListener('message', (event) => {
        const message = event.data;
        if (message.type === 'data') {
            data = message.payload;
            const nextMtimes = {};
            const changed = new Set();
            data.roots.forEach((root) => {
                root.features.forEach((feature) => {
                    nextMtimes[feature.dir] = feature.mtime;
                    if (prevMtimes && prevMtimes[feature.dir] !== undefined &&
                        feature.mtime > prevMtimes[feature.dir]) {
                        changed.add(feature.dir);
                    }
                });
            });
            prevMtimes = nextMtimes;
            flashSet = changed;
            render();
        }
    });

    vscode.postMessage({ type: 'ready' });
}());
