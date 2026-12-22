// Build the static demo from the trusted files next to this module.
// This narrow transform intentionally rejects changes to the module boundary.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

const marker = '<!--INLINE_APP-->';
const api = 'fields, projectTable, instant, KINDS, SPEAKERS, FRAMES, pending, within';
const linkage = "import { " + api + " } from './ledger.mjs';";
const contextApi = 'revisit, prepareQuestions, speechScanner, neighborWindowMs, entryChecks';
const search = "import { " + contextApi + " } from './revisit.mjs';";
const wording = "import { compareWording } from './wording.mjs';";
const sentences = "import { sentenceSelections } from './sentences.mjs';";
const signing = "import { proofView } from './ledger.mjs';";
const exposed = 'recall, evidenceReceipt, checkEvidence';
const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');

function local(source) {
  return source.replace(/^export (?=const |function\*? |async function )/gm, '');
}

export function buildLab() {
  const html = read('lab.html');
  const ledger = local(read('ledger.mjs'));
  const context = local(read('revisit.mjs'));
  const reader = local(read('recall.mjs'));
  const proof = local(read('receipts.mjs'));
  const view = read('lab.mjs');
  if (html.split(marker).length !== 2 || /<\/?script\b/i.test(html) ||
      !proof.split('\n').includes(signing) || ![linkage, search, wording, sentences].every(line => reader.split('\n').includes(line))) {
    throw new Error('Check the inline marker and the module imports.');
  }

  // Keep the ledger helpers private, and give the view only the public read operations.
  const script = [
    "((api) => {", "'use strict';", "const { " + exposed + " } = api;", view, "})((() => {", "'use strict';",
    "const { proofView, " + api + " } = (() => {", ledger, "return { proofView, " + api + " };", "})();",
    'const { ' + contextApi + ' } = (() => {', context, 'return { ' + contextApi + ' };', '})();',
    "const { evidenceReceipt, checkEvidence } = (() => {", proof.replace(signing, ''),
    "return { evidenceReceipt, checkEvidence };", "})();",
    "const compareWording = (() => {", local(read('wording.mjs')), "return compareWording;", "})();",
    "const sentenceSelections = (() => {", local(read('sentences.mjs')), "return sentenceSelections;", "})();",
    reader.replace(linkage, '').replace(search, '').replace(wording, '').replace(sentences, ''), "return { " + exposed + " };", '})());',
  ].join('\n');
  if (/<\/?script\b/i.test(script) || /\b(?:import|export)\b/.test(script)) {
    throw new Error('Unexpected script tag or module dependency in the demo.');
  }
  new Script(script, { filename: 'demo-inline.js' }); // Syntax only. Do not run DOM code in Node.
  return html.replace(marker, () => '<script>\n' + script + '\n</script>').replace(/\n/g, '\r\n');
}

// A second, independent offline story. No search internals or filesystem
// handles are handed to its controller. Import boundaries are checked above
// and below so bundling cannot accidentally expose a different API.
export function buildWind() {
  const html = read('wind.html');
  const view = read('wind.mjs');
  const ledger = local(read('ledger.mjs'));
  const routes = local(read('connections.mjs'));
  const proof = local(read('receipts.mjs'));
  const routeAPI = 'proofView, fields, identifier, arrayItem';
  const routeImport = "import { " + routeAPI + " } from './ledger.mjs';";
  if (html.split(marker).length !== 2 || /<\/?script\b/i.test(html) ||
      !proof.split('\n').includes(signing) || !routes.split('\n').includes(routeImport))
    throw new Error('Check the story marker and its module boundaries.');
  const script = [
    "((api) => {", "'use strict';",
    "const { connect, project, evidenceReceipt, checkEvidence } = api;", view, "})((() => {", "'use strict';",
    "const { project, " + routeAPI + " } = (() => {", ledger, "return { project, " + routeAPI + " };", "})();",
    "const connect = (() => {", routes.replace(routeImport, ''), "return connect;", "})();",
    proof.replace(signing, ''), "return { connect, project, evidenceReceipt, checkEvidence };", "})());",
  ].join('\n');
  if (/<\/?script\b/i.test(script) || /\b(?:import|export)\b/.test(script))
    throw new Error('Unexpected script tag or module dependency in the story.');
  new Script(script, { filename:'story-inline.js' });
  return html.replace(marker, () => '<script>\n' + script + '\n</script>').replace(/\n/g, '\r\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const story = process.argv[2] === 'wind';
  const file = story ? 'wind-story.html' : 'demo.html';
  try {
    if (process.argv[2] && !story) throw new Error('Unknown demo.');
    writeFileSync(file, story ? buildWind() : buildLab(), { encoding: 'utf8', flag: 'wx' });
    console.log('Created ' + file);
  } catch (error) {
    const exists = error.code === 'EEXIST';
    console.error(JSON.stringify({
      ok: false, code: error.code ?? 'BUILD',
      error: exists ? file + ' already exists.' : 'Could not build ' + file + '.',
      hint: exists ? 'Run from another directory to keep the existing file.' :
        'Check the source files next to build-lab.mjs and write access in the working directory.',
    }));
    process.exitCode = 1;
  }
}
