#!/usr/bin/env node
// Lints a TBA case (plan.md, fix-plan.md, sequence.md, api-blueprint.md) against the team conventions of
// OPENBOT-ADAPTATION.md, so that a rule is enforced by a check instead of by a sentence an agent can skip.
//
//   node check-plan.mjs <case-dir | file ...> [--repo-prefix hc-my-career-] [--build-ready] [--json]
//
// --build-ready: the gate before the user approves a plan. It fails while the plan still has an open question or
// lacks what TBA Flusher and TBQA need to finish without asking anyone (see "No questions until the end" in OPENBOT-ADAPTATION.md).
// jira-design.txt (the plain-text caveman design summary that is posted to Jira) is linted whenever it exists and
// is required by --build-ready (see "Design summary in Jira").
//
// A case dir is .tba/cases/<KEY>. Exit codes: 0 clean | 1 problems found | 2 bad usage.
// Every message names the file, the line, the rule id and the fix. No dependencies.

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const buildReady = args.includes('--build-ready');
const pIdx = args.indexOf('--repo-prefix');
const prefix = pIdx >= 0 ? (args[pIdx + 1] || '') : '';
const targets = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--repo-prefix');
if (!targets.length) { console.error('usage: node check-plan.mjs <case-dir | file ...> [--repo-prefix <prefix>] [--build-ready] [--json]'); process.exit(2); }

const problems = [];
const add = (file, line, rule, message, fix) => problems.push({ file, line, rule, message, fix });
const read = (f) => fs.readFileSync(f, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');

// ---- fenced code blocks
function fences(text) {
  const out = []; let cur = null;
  text.split('\n').forEach((l, i) => {
    const m = /^\s*```(\S*)\s*$/.exec(l);
    if (m) {
      if (cur) { cur.end = i + 1; out.push(cur); cur = null; }
      else cur = { lang: m[1].toLowerCase(), start: i + 1, body: [] };
    } else if (cur) cur.body.push({ text: l, line: i + 1 });
  });
  if (cur) out.push({ ...cur, end: -1, unclosed: true });
  return out;
}

// ---- mermaid
function checkMermaid(file, text, { requireSequence }) {
  const mer = fences(text).filter((f) => f.lang === 'mermaid');
  if (requireSequence && !mer.some((f) => f.body.some((b) => /^\s*sequenceDiagram\b/.test(b.text)))) {
    add(file, 1, 'sequence-required', 'there is no mermaid block that starts a sequenceDiagram', 'add a ```mermaid block with sequenceDiagram: user, web, API, DB (the main card always needs one)');
  }
  for (const f of mer) {
    if (f.unclosed) add(file, f.start, 'mermaid-unclosed', 'a mermaid fence is never closed', 'close it with ```');
    for (const b of f.body) {
      if (b.text.trim() === '') add(file, b.line, 'mermaid-blank-line', 'blank line inside a mermaid fence', 'remove the blank line: the Jira converter cuts the diagram into paragraphs there');
      const m = /(?:-->>|->>|--x|-x|--\)|-\))\s*[^:\n]+:\s*(.*)$/.exec(b.text);
      if (m && /[;#:]/.test(m[1])) add(file, b.line, 'mermaid-message-chars', "the message text of an arrow contains ';', '#' or ':'", "rewrite the message without ; # or : (the mermaid parser breaks on them)");
    }
  }
}

// ---- API blueprint
const METHODS = /^(GET|POST|PUT|PATCH|DELETE)$/;
const junk = (l) => /^\s*(-{3,}|```.*)\s*$/.test(l) || /EXAMPLE\s*-{3,}\s*$/.test(l);

function loose(src) {   // request side: Go types such as *multipart.FileHeader are allowed as bare values
  return src.replace(/(:\s*)(\*?[A-Za-z_][\w.[\]*]*)(?=\s*(?:,|}|\n|$))/g, (m, a, tok) => (/^(true|false|null)$/.test(tok) ? m : `${a}"<go-type>"`));
}

function checkBlueprint(file, text) {
  const lines = text.split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (/^\s*\/\/\s*ENDPOINT\s*:/.test(l)) starts.push(i); });
  if (!starts.length) { add(file, 1, 'blueprint-empty', 'no "// ENDPOINT:" block found', 'write every endpoint as // ENDPOINT, // METHOD, // SERVICE, then //RESP (see reference/example_api_blueprint.md)'); return; }
  starts.forEach((s, bi) => {
    const e = bi + 1 < starts.length ? starts[bi + 1] : lines.length;
    const block = lines.slice(s, e);
    const field = (name) => {
      const idx = block.findIndex((l) => new RegExp(`^\\s*//\\s*${name}\\s*:`).test(l));
      return idx < 0 ? null : { v: block[idx].replace(/^[^:]*:/, '').trim(), line: s + idx + 1, idx };
    };
    const ep = field('ENDPOINT'); const me = field('METHOD'); const sv = field('SERVICE');
    const where = `${me?.v || '?'} ${ep.v}`;
    if (!ep.v.startsWith('/')) add(file, ep.line, 'blueprint-endpoint', `ENDPOINT "${ep.v}" does not start with /`, 'write the path as /resource/:id');
    if (!me) add(file, s + 1, 'blueprint-method-missing', `${where}: no // METHOD line`, 'add // METHOD: GET|POST|PUT|PATCH|DELETE');
    else if (!METHODS.test(me.v)) add(file, me.line, 'blueprint-method', `${where}: METHOD "${me.v}" is not GET, POST, PUT, PATCH or DELETE`, 'use one of the five methods in upper case');
    if (!sv) add(file, s + 1, 'blueprint-service-missing', `${where}: no // SERVICE line`, 'add // SERVICE: <repo folder name> so the blueprint can go to the right backend subtask');
    else if (!/^[a-z0-9][a-z0-9-]*$/.test(sv.v)) add(file, sv.line, 'blueprint-service-format', `${where}: SERVICE "${sv.v}" is not a repo folder name`, 'use the lower-case repo name, for example hc-my-career-api-planning');
    else if (prefix && !sv.v.startsWith(prefix)) add(file, sv.line, 'blueprint-service-prefix', `${where}: SERVICE "${sv.v}" does not start with the repo prefix "${prefix}"`, 'use a repo name of this team (see TEAM-PROFILE.md)');

    const iResp = block.findIndex((l) => /^\s*\/\/\s*RESP\s*:/.test(l));
    const iIn = block.findIndex((l) => /^\s*\/\/\s*(QUERYPARAMS|BODY|REQ)\b/.test(l));
    const tail = (from, to) => block.slice(from, to).filter((l) => !junk(l)).join('\n').trim();

    if (iIn >= 0) {
      const src = tail(iIn + 1, iResp >= 0 && iResp > iIn ? iResp : block.length);
      if (src) { try { JSON.parse(loose(src)); } catch (err) { add(file, s + iIn + 1, 'blueprint-input-json', `${where}: the request part is not valid JSON (${err.message})`, 'fix the commas and brackets; a Go type such as *multipart.FileHeader is allowed as a bare value'); } }
    }
    if (iResp < 0) { add(file, s + 1, 'blueprint-resp-missing', `${where}: no //RESP section`, 'add //RESP: with a realistic JSON example read from the real entity'); return; }
    const src = tail(iResp + 1, block.length);
    if (!src) { add(file, s + iResp + 1, 'blueprint-resp-empty', `${where}: //RESP is empty`, 'write the JSON the endpoint returns'); return; }
    if (/^\{\s*(\.\.\.|…)\s*\}$/.test(src) || /(^|[:,\[]\s*)(\.\.\.|…)(\s*[,\]}]|$)/.test(src)) { add(file, s + iResp + 1, 'blueprint-resp-placeholder', `${where}: //RESP is a placeholder`, 'write a realistic example with the field names of the real struct (read the entity in the repo)'); return; }
    try { JSON.parse(src); } catch (err) { add(file, s + iResp + 1, 'blueprint-resp-json', `${where}: //RESP is not valid JSON (${err.message})`, 'fix the commas and brackets so that JSON.parse accepts it'); }
  });
}

// ---- plan.md subtasks
function checkSubtasks(file, text) {
  const lines = text.split('\n');
  const h = lines.findIndex((l) => /^#{2,3}\s+.*subtask/i.test(l));
  if (h < 0) { add(file, 1, 'subtasks-missing', 'there is no "Subtasks" section', 'add the section with one item per proposed subtask: [REPO-NAME-UPPERCASE] Title'); return; }
  for (let i = h + 1; i < lines.length && !/^#{1,3}\s/.test(lines[i]); i++) {
    const m = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(lines[i]);
    if (!m) continue;
    if (!/^`?\[[A-Z0-9][A-Z0-9-]*\]`?\s+\S/.test(m[1])) add(file, i + 1, 'subtask-format', `subtask "${m[1].slice(0, 60)}" does not start with an UPPER-CASE [REPO-NAME] tag`, 'write [HC-MY-CAREER-WEB] Title (upper case, one repo per subtask)');
  }
}

// ---- build-ready gate: nothing may be left to ask after the user approves
const CONTRACT_LABELS = ['Repo', 'Branch', 'Base', 'Repo state', 'Files', 'Behavior', 'Tests', 'Commands', 'Must not change', 'Done when'];
const OPEN_MARKER = /TODO\s*\(ยังไม่\s*confirm|\bTBD\b|\?\?\?/i;
const labelRe = (l) => new RegExp('^\\s*(?:[-*]\\s*)?\\**' + l.replace(' ', '\\s+') + '\\**\\s*:\\**\\s*(.*)$', 'i');

function sectionRange(lines, re) {
  const h = lines.findIndex((l) => /^##\s/.test(l) && re.test(l));
  if (h < 0) return null;
  let e = lines.length;
  for (let i = h + 1; i < lines.length; i++) if (/^##\s/.test(lines[i])) { e = i; break; }
  return [h, e];
}

function checkBuildReady(file, text, kind) {
  const lines = text.split('\n');
  lines.forEach((l, i) => { if (OPEN_MARKER.test(l)) add(file, i + 1, 'open-marker', `an open point is still in the plan ("${l.trim().slice(0, 60)}")`, 'ask the user now and write the answer, or write the default as a decision that the user approves with the plan'); });
  if (!lines.some((l) => /^\s*(?:[-*]\s*)?\**Open questions\**\s*:\**\s*0\b/i.test(l))) add(file, 1, 'open-questions-line', 'the line "Open questions: 0" is missing', 'when every question is answered, write "Open questions: 0" near the top; if it is not 0, do not ask for approval yet');
  if (!sectionRange(lines, /decisions|provenance/i)) add(file, 1, 'decisions-missing', 'there is no "Decisions" (or Provenance) section', 'list every decision with its source: user confirmed, from code <file>, or PlanMan default (reason)');

  const sec = sectionRange(lines, /build contract/i);
  if (!sec) { add(file, 1, 'contract-missing', 'there is no "Build contract" section', 'add "## Build contract" with one "### [REPO-NAME] Title" block per subtask (a fix plan: the section itself) holding ' + CONTRACT_LABELS.join(', ')); return; }
  const [from, to] = sec;
  const blocks = [];
  for (let i = from + 1; i < to; i++) if (/^###\s/.test(lines[i])) blocks.push({ head: lines[i], start: i, end: to });
  blocks.forEach((b, k) => { b.end = k + 1 < blocks.length ? blocks[k + 1].start : to; });
  const units = blocks.length ? blocks : [{ head: lines[from], start: from, end: to }];
  for (const u of units) {
    const body = lines.slice(u.start + 1, u.end);
    for (const label of CONTRACT_LABELS) {
      const idx = body.findIndex((l) => labelRe(label).test(l));
      if (idx < 0) { add(file, u.start + 1, 'contract-label-missing', `"${u.head.replace(/^#+\s*/, '').slice(0, 50)}": the label "${label}:" is missing`, `write "${label}:" with a concrete value (the builder cannot ask the user)`); continue; }
      const same = labelRe(label).exec(body[idx])[1].trim();
      const next = body.slice(idx + 1).find((l) => l.trim() !== '');
      const hasNext = next && !/^\s*(?:[-*]\s*)?\**[A-Za-z ]+\**\s*:/.test(next) && !/^#/.test(next);
      if (!same && !hasNext) add(file, u.start + idx + 2, 'contract-label-empty', `"${label}:" has no value`, 'write the real value, not an empty label');
    }
  }
  if (kind === 'plan') {
    const subs = [];
    const h = lines.findIndex((l) => /^#{2,3}\s+.*subtask/i.test(l));
    if (h >= 0) for (let i = h + 1; i < lines.length && !/^#{1,3}\s/.test(lines[i]); i++) { const m = /^\s*(?:[-*]|\d+[.)])\s+`?(\[[A-Z0-9][A-Z0-9-]*\])/.exec(lines[i]); if (m) subs.push(m[1]); }
    for (const tag of subs) if (!blocks.some((b) => b.head.includes(tag))) add(file, from + 1, 'contract-subtask-missing', `the subtask ${tag} has no "### ${tag} ..." block in the Build contract`, 'add one block per proposed subtask');
  }
}

// ---- the Jira design comment (jira-design.txt): plain text, caveman, one per card
const JIRA_LABELS = ['Goal', 'Flow', 'Change', 'Decisions', 'Not changed', 'Open questions', 'Plan file'];
const MD_TELLS = [
  [/^\s{0,3}#{1,6}\s/, 'a markdown heading (#)'],
  [/\*\*[^*\n]+\*\*|__[^_\n]+__/, 'bold (** or __)'],
  [/`/, 'a backtick'],
  [/^\s*\|.*\|\s*$/, 'a table row (|)'],
  [/\]\([^)]*\)/, 'a markdown link [text](url)'],
  [/^\s*>\s/, 'a quote (>)'],
  [/^\s*[*+]\s+\S/, 'a * or + bullet (use - or 1.)'],
];

function checkJiraDesign(file, text, { key, needSubtasks }) {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  const m = first >= 0 ? /^DESIGN\s+([A-Z][A-Z0-9]*-\d+)\s+v(\d+)\b/.exec(lines[first].trim()) : null;
  if (!m) add(file, first + 1, 'jira-design-header', 'the first line must be "DESIGN <KEY> v<N> <date>"; the next run finds the old comment by it', 'start with e.g. "DESIGN RTRCDS-1234 v1 2026-11-27"');
  else if (key && m[1] !== key) add(file, first + 1, 'jira-design-key', `the header says ${m[1]} but the case is ${key}`, 'write the card key of this case');
  lines.forEach((l, i) => {
    for (const [re, what] of MD_TELLS) if (re.test(l)) { add(file, i + 1, 'jira-markdown', `markdown in a Jira comment: ${what}`, 'plain text only: labels with a colon, "-" or "1." lists, "A -> B: message" lines for the flow'); break; }
    if (l.length > 200) add(file, i + 1, 'jira-line-long', `line is ${l.length} chars (max 200)`, 'caveman: one short idea per line');
  });
  if (lines.filter((l) => l.trim()).length > 45) add(file, 0, 'jira-too-long', 'more than 45 lines: this is a summary, not the plan', 'keep the summary; the detail stays in plan.md');
  const need = needSubtasks ? [...JIRA_LABELS.slice(0, 3), 'Subtasks', ...JIRA_LABELS.slice(3)] : JIRA_LABELS;
  for (const label of need) {
    const re = new RegExp('^\\s*' + label.replace(' ', '\\s+') + '\\s*:\\s*(.*)$', 'i');
    const i = lines.findIndex((l) => re.test(l));
    if (i < 0) add(file, 0, 'jira-label-missing', `missing the line "${label}:"`, `add "${label}: ..." (a short caveman line, or a list under it)`);
    else if (!re.exec(lines[i])[1].trim() && !/^\s*(?:[-]|\d+[.)])\s+\S/.test(lines.slice(i + 1).find((x) => x.trim()) || '')) add(file, i + 1, 'jira-label-empty', `"${label}:" has no value`, 'write the value on the same line or as a list below it');
  }
  if (buildReady) {
    const q = lines.findIndex((l) => /^\s*Open\s+questions\s*:/i.test(l));
    if (q >= 0 && !/^\s*Open\s+questions\s*:\s*0\s*$/i.test(lines[q])) add(file, q + 1, 'jira-open-questions', 'the design comment must say "Open questions: 0"', 'close every question first, then write 0');
    lines.forEach((l, i) => { if (OPEN_MARKER.test(l)) add(file, i + 1, 'open-marker', 'open marker in the Jira design comment', 'replace it with a decision'); });
  }
}

// ---- dispatch
function checkFile(file) {
  const name = path.basename(file).toLowerCase();
  const text = read(file);
  if (name === 'jira-design.txt') { const k = path.basename(path.dirname(path.resolve(file))); return checkJiraDesign(file, text, { key: /^[A-Z][A-Z0-9]*-\d+$/.test(k) ? k : '', needSubtasks: fs.existsSync(path.join(path.dirname(file), 'plan.md')) }); }
  if (/blueprint/.test(name)) return checkBlueprint(file, text);
  if (name === 'plan.md') { checkMermaid(file, text, { requireSequence: true }); checkSubtasks(file, text); if (buildReady) checkBuildReady(file, text, 'plan'); return; }
  if (name === 'fix-plan.md') { checkMermaid(file, text, { requireSequence: false }); if (buildReady) checkBuildReady(file, text, 'fix'); return; }
  if (name === 'sequence.md') return checkMermaid(file, text, { requireSequence: true });
  return checkMermaid(file, text, { requireSequence: false });
}

for (const t of targets) {
  if (!fs.existsSync(t)) { console.error(`not found: ${t}`); process.exit(2); }
  if (fs.statSync(t).isDirectory()) {
    const names = ['plan.md', 'fix-plan.md', 'sequence.md', 'api-blueprint.md'].filter((n) => fs.existsSync(path.join(t, n)));
    if (!names.some((n) => n === 'plan.md' || n === 'fix-plan.md')) { add(t, 0, 'case-empty', 'the case folder has neither plan.md nor fix-plan.md', 'write the plan first'); continue; }
    if (fs.existsSync(path.join(t, 'jira-design.txt'))) names.push('jira-design.txt');
    else if (buildReady) add(path.join(t, 'jira-design.txt'), 0, 'jira-design-missing', 'no jira-design.txt: the design summary for the Jira comment is part of finishing the design', 'write jira-design.txt (OPENBOT-ADAPTATION.md, "Design summary in Jira")');
    for (const n of names) checkFile(path.join(t, n));
  } else checkFile(t);
}

if (asJson) console.log(JSON.stringify(problems, null, 2));
else if (!problems.length) console.log('OK: no problems found');
else {
  for (const p of problems) console.log(`${p.file}:${p.line}: [${p.rule}] ${p.message}. Fix: ${p.fix}`);
  console.log(`\n${problems.length} problem(s)`);
}
process.exit(problems.length ? 1 : 0);
