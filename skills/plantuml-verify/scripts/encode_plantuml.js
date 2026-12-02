#!/usr/bin/env node
// Encodes PlantUML source into the URL form the PlantUML server accepts and
// prints the SVG and PNG render URLs.
//
// Usage:
//   node encode_plantuml.js <path-to-source-file>
//   node encode_plantuml.js -            (reads the source from standard input)
//
// Only Node.js built-in modules are used so the script runs without an install step.

'use strict';

const fs = require('fs');
const zlib = require('zlib');

// Base URL of the PlantUML server. Override with PLANTUML_SERVER_URL to keep
// private diagrams on a local server.
const SERVER_URL = (process.env.PLANTUML_SERVER_URL || 'https://www.plantuml.com/plantuml').replace(/\/+$/, '');

// PlantUML's own 64-character alphabet. It differs from standard Base64, so
// Buffer#toString('base64') cannot be used here.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

/**
 * Compresses the source with raw deflate and encodes it with PlantUML's alphabet.
 *
 * @param {string} source PlantUML source text.
 * @returns {string} The encoded form used as the last URL path segment.
 */
function encodePlantUml(source) {
  const compressed = zlib.deflateRawSync(Buffer.from(source, 'utf-8'));
  let encoded = '';

  // Three input bytes become four output characters. Missing trailing bytes are
  // treated as zero, which is what the PlantUML server expects.
  for (let offset = 0; offset < compressed.length; offset += 3) {
    const firstByte = compressed[offset] || 0;
    const secondByte = compressed[offset + 1] || 0;
    const thirdByte = compressed[offset + 2] || 0;
    const combined = (firstByte << 16) | (secondByte << 8) | thirdByte;

    encoded += ALPHABET[(combined >> 18) & 0x3f];
    encoded += ALPHABET[(combined >> 12) & 0x3f];
    encoded += ALPHABET[(combined >> 6) & 0x3f];
    encoded += ALPHABET[combined & 0x3f];
  }

  return encoded;
}

/**
 * Reads the PlantUML source named by the command-line argument.
 *
 * @param {string} sourceArgument A file path, or "-" for standard input.
 * @returns {string} The source text.
 */
function readSource(sourceArgument) {
  if (sourceArgument === '-') {
    // File descriptor 0 is standard input.
    return fs.readFileSync(0, 'utf-8');
  }

  return fs.readFileSync(sourceArgument, 'utf-8');
}

function main() {
  const sourceArgument = process.argv[2];

  if (!sourceArgument) {
    console.error('Usage: node encode_plantuml.js <path-to-source-file | ->');
    process.exit(2);
  }

  let source;
  try {
    source = readSource(sourceArgument);
  } catch (error) {
    console.error(`Cannot read the PlantUML source: ${error.message}`);
    process.exit(2);
  }

  if (source.trim() === '') {
    console.error('The PlantUML source is empty.');
    process.exit(2);
  }

  const encoded = encodePlantUml(source);
  console.log(`SVG: ${SERVER_URL}/svg/${encoded}`);
  console.log(`PNG: ${SERVER_URL}/png/${encoded}`);
}

main();
