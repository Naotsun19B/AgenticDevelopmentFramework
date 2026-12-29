'use strict';

const WORDS = new Map(Object.entries(require('./words.json')));

/**
 * Format numbered workflow folders for display only. Keep the original name
 * for paths, commands and Q&A keys, even when two labels look identical.
 * @param {string} name
 * @returns {string}
 */
function featureDisplayName(name) {
    // Only backlog folders can bundle IDs. Keep the separators before converting title words.
    const match = /^(b-\d+(?:-\d{3,})*|d-\d+)(?:-([a-z0-9]+(?:-[a-z0-9]+)*))?$/.exec(name);
    if (!match) {
        return name;
    }

    const identifier = match[1].toUpperCase();
    if (!match[2]) {
        return identifier;
    }

    const title = match[2].split('-').map((word) => {
        const spelling = WORDS.get(word);
        return typeof spelling === 'string' && spelling ? spelling : word[0].toUpperCase() + word.slice(1);
    }).join('');
    return identifier + '-' + title;
}

module.exports = { featureDisplayName };
