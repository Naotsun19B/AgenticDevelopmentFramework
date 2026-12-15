'use strict';

// Compare semantic state across moves. Exclude paths, UI labels, prose and timestamps.
const parser = require('../core/ai-work-parser.js');

function summary(section) {
    if (section.error) {
        throw new Error(section.source + ': ' + section.error);
    }
    if (!section.present) {
        return null;
    }
    if (section.entries) {
        return section.entries.map((entry) => [entry.id, entry.status]);
    }
    return [section.total, section.done, section.fail, section.skipped, section.manual, section.held,
        section.groups.flatMap((group) => group.items.map((item) => [item.id, item.status || item.state]))];
}

// Resolve the knowledge tree too, so duplicate names there cannot pass validation.
parser.readKnowledge(process.argv[2]);
parser.readWorkOrder(process.argv[2]);
const features = parser.readFeatures(process.argv[2]);
const result = features.map((feature) => {
    try {
        return [feature.name, feature.route, summary(feature.tasks), summary(feature.checks), summary(feature.decisions)];
    } catch (error) {
        throw new Error(feature.name + '/' + error.message);
    }
});
process.stdout.write(JSON.stringify(result));
