// Tests of check-plan.mjs. Run: node --test scripts/test/   (Node 20+, no dependencies)
// Each rule is proven on a mistake that really happened: the retro of RTRCDS-4081 (blank line in a mermaid fence,
// missing sequence diagram, blueprint pattern) and the typos of the team's own example_api_blueprint.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'check-plan.mjs');
const exampleFile = path.join(here, '..', '..', 'reference', 'example_api_blueprint.md');

const GOOD_PLAN = [
  '# KEY-1 — Pre-Build Trial', '', '## Sequence', '```mermaid', 'sequenceDiagram', '  participant W as Web', '  participant A as API',
  '  W->>A: GET /career-form/latest', '  A-->>W: 200 พร้อมข้อมูล', '```', '', '## Subtasks ที่เสนอ',
  '- `[HC-MY-CAREER-API-PLANNING]` เพิ่ม endpoint latest', '- `[HC-MY-CAREER-WEB]` ปรับเมนู', '',
].join('\n');
const GOOD_BP = [
  '```', '// ENDPOINT: /career-form/latest/:user_id', '// METHOD: GET', '// SERVICE: hc-my-career-api-planning', '',
  '//RESP:', '{', '  "id": 12, "fiscal_year": 2026, "status": "Launched"', '}', '```', '',
].join('\n');

const GOOD_JIRA = [
  'DESIGN RTRCDS-1 v1 2026-11-27', 'Goal: หน้า web ดึงฟอร์มล่าสุดของ user',
  'Flow:', '1. Web -> API: GET /career-form/latest/:user_id', '2. API -> Web: 200 ฟอร์ม หรือ 404 ถ้าไม่มี',
  'Change: เพิ่ม endpoint latest ใน planning, ปรับเมนูใน web', 'Subtasks:', '- [HC-MY-CAREER-API-PLANNING] เพิ่ม endpoint latest', '- [HC-MY-CAREER-WEB] ปรับเมนู',
  'Decisions: base main (ผู้ใช้ยืนยัน), ไม่แก้ list endpoint (default: เล็กสุด)', 'Not changed: list endpoint, schema ตาราง',
  'Open questions: 0', 'Plan file: .tba/cases/RTRCDS-1/plan.md', '',
].join('\n');

function run(files, extra = []) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'check-plan-')), 'RTRCDS-1');
  fs.mkdirSync(dir);
  // a build-ready case also needs its Jira design summary, unless the test gives its own (or null to leave it out)
  if (extra.includes('--build-ready') && !('jira-design.txt' in files)) files = { 'jira-design.txt': GOOD_JIRA, ...files };
  for (const [n, c] of Object.entries(files)) if (c !== null) fs.writeFileSync(path.join(dir, n), c);
  const r = spawnSync(process.execPath, [script, dir, '--json', ...extra], { encoding: 'utf8' });
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  return { code: r.status, problems: r.stdout.trim().startsWith('[') ? JSON.parse(r.stdout) : [], raw: r.stdout + r.stderr };
}
const rules = (r) => r.problems.map((p) => p.rule);

test('a correct case passes', () => {
  const r = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP });
  assert.equal(r.code, 0, r.raw);
  assert.deepEqual(rules(r), []);
});

test('retro 2.4: a plan without a sequence diagram is rejected', () => {
  const r = run({ 'plan.md': GOOD_PLAN.replace('sequenceDiagram', 'flowchart TD') });
  assert.equal(r.code, 1);
  assert.ok(rules(r).includes('sequence-required'));
});

test('retro bug 2: a blank line inside a mermaid fence is rejected and the line is named', () => {
  const r = run({ 'plan.md': GOOD_PLAN.replace('  participant A as API', '  participant A as API\n') });
  assert.ok(rules(r).includes('mermaid-blank-line'));
  assert.ok(r.problems.find((p) => p.rule === 'mermaid-blank-line').line > 0);
});

test('retro 2.5: ; # : inside an arrow message are rejected', () => {
  for (const bad of ['GET /x; ok', 'GET /x # ok', 'POST /x: body']) {
    const r = run({ 'plan.md': GOOD_PLAN.replace('GET /career-form/latest', bad) });
    assert.ok(rules(r).includes('mermaid-message-chars'), `not rejected: ${bad}`);
  }
});

test('a blank line inside a non-mermaid fence is allowed (the team blueprint pattern has them)', () => {
  const r = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP });
  assert.equal(r.code, 0);
});

test('subtask tags must be UPPER CASE', () => {
  const r = run({ 'plan.md': GOOD_PLAN.replace('[HC-MY-CAREER-WEB]', '[hc-my-career-web]') });
  assert.ok(rules(r).includes('subtask-format'));
});

test('blueprint: //RESP must be valid JSON (a missing comma is caught)', () => {
  const r = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace('"fiscal_year": 2026,', '"fiscal_year": 2026') });
  assert.ok(rules(r).includes('blueprint-resp-json'));
});

test('blueprint: a placeholder //RESP is rejected', () => {
  const r = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace(/\{[\s\S]*?\n\}/, '{...}') });
  assert.ok(rules(r).includes('blueprint-resp-placeholder'));
});

test('blueprint: METHOD, SERVICE and RESP are required, SERVICE must be a repo name', () => {
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace('// METHOD: GET\n', '') })).includes('blueprint-method-missing'));
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace('// METHOD: GET', '// METHOD: FETCH') })).includes('blueprint-method'));
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace(/\/\/ SERVICE:.*\n/, '') })).includes('blueprint-service-missing'));
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace('hc-my-career-api-planning', 'Planning API') })).includes('blueprint-service-format'));
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP.replace(/\/\/RESP:[\s\S]*?\n\}\n/, '') })).includes('blueprint-resp-missing'));
});

test('blueprint: --repo-prefix enforces the repo prefix of the team', () => {
  assert.equal(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP }, ['--repo-prefix', 'hc-my-career-']).code, 0);
  assert.ok(rules(run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': GOOD_BP }, ['--repo-prefix', 'hc-ed-'])).includes('blueprint-service-prefix'));
});

test('a case folder with no plan is rejected', () => {
  assert.ok(rules(run({ 'api-blueprint.md': GOOD_BP })).includes('case-empty'));
});

test('REAL PAST MISTAKE: the typos of the team example blueprint are caught, and the fixed copy passes', () => {
  const raw = fs.readFileSync(exampleFile, 'utf8').replace(/\r\n/g, '\n');
  const bad = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': raw });
  assert.equal(bad.code, 1, bad.raw);
  assert.ok(rules(bad).includes('blueprint-resp-json'), 'the unclosed [ in the GET response must be caught');
  assert.ok(rules(bad).includes('blueprint-input-json'), 'the missing comma after "user_id" in the POST/PUT body must be caught');
  const fixed = raw
    .replace('"created_at": "2026-01-10 16:09:00"\n}\n}', '"created_at": "2026-01-10 16:09:00"\n}\n]\n}')
    .replaceAll('"user_id": "U00001"\n"file"', '"user_id": "U00001",\n"file"');
  const ok = run({ 'plan.md': GOOD_PLAN, 'api-blueprint.md': fixed });
  assert.equal(ok.code, 0, ok.raw);
});

// ---------- build-ready gate (--build-ready): no question may be left after the user approves
const LABELS = ['Repo: hc-my-career-api-planning', 'Branch: feature/<key-lower>', 'Base: main', 'Repo state: clean, no unshipped sibling branch', 'Files: internal/handler/career_form.go (add GetLatest)', 'Behavior: GET returns the latest form; 404 when none', 'Tests: TestGetLatest_NotFound, TestGetLatest_OK', 'Commands: go test ./...', 'Must not change: existing list endpoint', 'Done when: both tests pass and the blueprint matches'];
const contract = (head, labels = LABELS) => [`### ${head}`, ...labels.map((l) => `- **${l.split(':')[0]}:**${l.slice(l.indexOf(':') + 1)}`), ''].join('\n');
const READY_PLAN = GOOD_PLAN.replace('# KEY-1 — Pre-Build Trial\n', '# KEY-1 — Pre-Build Trial\n\nOpen questions: 0\n') +
  '\n## Build contract\n\n' + contract('[HC-MY-CAREER-API-PLANNING] เพิ่ม endpoint latest') + contract('[HC-MY-CAREER-WEB] ปรับเมนู') +
  '\n## Decisions\n\n- Base branch main: จากโค้ด (ผู้ใช้ยืนยัน)\n';
const BR = ['--build-ready'];

test('build-ready: a complete plan passes, and the same plan passes the normal check too', () => {
  const r = run({ 'plan.md': READY_PLAN }, BR);
  assert.equal(r.code, 0, r.raw);
  assert.equal(run({ 'plan.md': READY_PLAN }).code, 0);
});

test('REAL PAST MISTAKE: a plan with no Build contract (what PlanMan wrote before) is not build-ready', () => {
  const r = run({ 'plan.md': GOOD_PLAN }, BR);
  assert.equal(r.code, 1);
  assert.ok(rules(r).includes('contract-missing'));
  assert.ok(rules(r).includes('open-questions-line'));
  assert.equal(run({ 'plan.md': GOOD_PLAN }).code, 0, 'the normal check must stay unchanged');
});

test('build-ready: an open marker (TODO ยังไม่ confirm, TBD, ???) blocks approval and names the line', () => {
  for (const bad of ['TODO (ยังไม่ confirm) ชื่อ field', 'TBD', 'ใช้ index อะไร ???']) {
    const r = run({ 'plan.md': READY_PLAN.replace('Base: main', `Base: ${bad}`).replace('**Base:** main', `**Base:** ${bad}`) }, BR);
    assert.ok(rules(r).includes('open-marker'), `not rejected: ${bad}`);
    assert.ok(r.problems.find((p) => p.rule === 'open-marker').line > 0);
  }
});

test('build-ready: "Open questions: 0" is required and a non-zero count is refused', () => {
  assert.ok(rules(run({ 'plan.md': READY_PLAN.replace('Open questions: 0', 'Open questions: 2') }, BR)).includes('open-questions-line'));
});

test('build-ready: every contract label is required per subtask and must have a value', () => {
  for (const label of ['Repo', 'Branch', 'Base', 'Repo state', 'Files', 'Behavior', 'Tests', 'Commands', 'Must not change', 'Done when']) {
    const kept = LABELS.filter((l) => !l.startsWith(label + ':'));
    const plan = READY_PLAN.replace(contract('[HC-MY-CAREER-API-PLANNING] เพิ่ม endpoint latest'), contract('[HC-MY-CAREER-API-PLANNING] เพิ่ม endpoint latest', kept));
    const r = run({ 'plan.md': plan }, BR);
    assert.ok(r.problems.some((p) => p.rule === 'contract-label-missing' && p.message.includes(`"${label}:"`)), `label not required: ${label}`);
  }
  const empty = READY_PLAN.replace('- **Tests:** TestGetLatest_NotFound, TestGetLatest_OK', '- **Tests:**');
  assert.ok(rules(run({ 'plan.md': empty }, BR)).includes('contract-label-empty'));
});

test('build-ready: a proposed subtask without its own contract block is refused', () => {
  const plan = READY_PLAN.replace(contract('[HC-MY-CAREER-WEB] ปรับเมนู'), '');
  assert.ok(rules(run({ 'plan.md': plan }, BR)).includes('contract-subtask-missing'));
});

test('build-ready: the Decisions section is required', () => {
  assert.ok(rules(run({ 'plan.md': READY_PLAN.replace('## Decisions', '## Notes') }, BR)).includes('decisions-missing'));
});

test('build-ready: fix-plan.md uses one contract for the whole fix', () => {
  const fix = '# KEY-9 fix\n\nOpen questions: 0\n\n## Build contract\n\n' + LABELS.map((l) => `- **${l.split(':')[0]}:**${l.slice(l.indexOf(':') + 1)}`).join('\n') + '\n\n## Decisions\n\n- fix approach: PlanMan default (smallest change)\n';
  const ok = run({ 'fix-plan.md': fix }, BR);
  assert.equal(ok.code, 0, ok.raw);
  assert.ok(rules(run({ 'fix-plan.md': fix.replace(/## Build contract[\s\S]*?## Decisions/, '## Decisions') }, BR)).includes('contract-missing'));
});

// ---------- the Jira design comment (jira-design.txt): plain text, caveman, short, one per card
const jira = (t, extra = BR) => run({ 'plan.md': READY_PLAN, 'jira-design.txt': t }, extra);

test('jira-design: a plain caveman summary passes, with and without --build-ready', () => {
  assert.equal(jira(GOOD_JIRA).code, 0, jira(GOOD_JIRA).raw);
  assert.equal(jira(GOOD_JIRA, []).code, 0);
});

test('REAL PAST MISTAKE: the whole markdown plan pasted into Jira as the design comment is refused', () => {
  const r = jira(READY_PLAN);
  assert.ok(rules(r).includes('jira-markdown'));
  assert.ok(rules(r).includes('jira-design-header'));
  for (const bad of ['## Flow', '**Goal:** x', 'ใช้ `GET /x`', '| a | b |', '[doc](http://x)', '> quote', '* bullet']) {
    assert.ok(rules(jira(GOOD_JIRA.replace('Change: เพิ่ม endpoint latest ใน planning, ปรับเมนูใน web', bad))).includes('jira-markdown'), `not refused: ${bad}`);
  }
});

test('jira-design: the first line names the card, and the card must be this case', () => {
  assert.ok(rules(jira(GOOD_JIRA.replace('DESIGN RTRCDS-1 v1', 'ออกแบบ RTRCDS-1'))).includes('jira-design-header'));
  assert.ok(rules(jira(GOOD_JIRA.replace('DESIGN RTRCDS-1 v1', 'DESIGN RTRCDS-2 v1'))).includes('jira-design-key'));
});

test('jira-design: every label is required and needs a value; Subtasks only when there is a plan.md', () => {
  for (const label of ['Goal', 'Flow', 'Change', 'Subtasks', 'Decisions', 'Not changed', 'Open questions', 'Plan file']) {
    const kept = GOOD_JIRA.split('\n').filter((l) => !l.startsWith(label + ':')).join('\n');
    assert.ok(jira(kept, []).problems.some((p) => p.rule === 'jira-label-missing' && p.message.includes(`"${label}:"`)), `label not required: ${label}`);
  }
  assert.ok(rules(jira(GOOD_JIRA.replace('Goal: หน้า web ดึงฟอร์มล่าสุดของ user', 'Goal:'), [])).includes('jira-label-empty'));
  const fixOnly = run({ 'fix-plan.md': '# x\n', 'jira-design.txt': GOOD_JIRA.split('\n').filter((l) => !/^Subtasks:|^- \[/.test(l)).join('\n') }, []);
  assert.ok(!rules(fixOnly).includes('jira-label-missing'), fixOnly.raw);
});

test('jira-design: it is a summary: 45 lines and 200 chars per line at most', () => {
  assert.ok(rules(jira(GOOD_JIRA + Array.from({ length: 40 }, (_, i) => `- extra ${i}`).join('\n'), [])).includes('jira-too-long'));
  assert.ok(rules(jira(GOOD_JIRA.replace('Goal: ', 'Goal: ' + 'ก'.repeat(210)), [])).includes('jira-line-long'));
});

test('jira-design: build-ready needs the file, "Open questions: 0" and no open marker in it', () => {
  assert.ok(rules(run({ 'plan.md': READY_PLAN, 'jira-design.txt': null }, BR)).includes('jira-design-missing'));
  assert.equal(run({ 'plan.md': READY_PLAN }).code, 0, 'the normal check does not require the file');
  assert.ok(rules(jira(GOOD_JIRA.replace('Open questions: 0', 'Open questions: 2'))).includes('jira-open-questions'));
  assert.ok(rules(jira(GOOD_JIRA.replace('Goal: ', 'Goal: TBD '))).includes('open-marker'));
});
