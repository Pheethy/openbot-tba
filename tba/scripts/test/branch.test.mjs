// Tests of branch.mjs against real git repos in a temp folder. Run: node --test scripts/test/
// REAL PAST MISTAKE: the old script asked Jira for the card, OpenBot has no Jira token, so the step failed
// and the agent started writing code on whatever branch was checked out. These tests prove that the branch is made
// without any Jira call, and that --check fails while the repo is on the wrong branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'branch.mjs');
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tba-branch-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'hc-my-career-api-employee');
  sh(dir, 'init', '--bare', '-b', 'main', origin);
  sh(dir, 'clone', '-q', origin, work);
  sh(work, 'config', 'user.email', 't@example.com'); sh(work, 'config', 'user.name', 'test');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  sh(work, 'add', '.'); sh(work, 'commit', '-q', '-m', 'init'); sh(work, 'branch', '-M', 'main'); sh(work, 'push', '-q', '-u', 'origin', 'main');
  return { dir, work };
}
const run = (args, env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  let json = null; try { json = JSON.parse(r.stdout); } catch {}
  return { code: r.status, json, raw: r.stdout + r.stderr };
};
const current = (work) => sh(work, 'branch', '--show-current').stdout.trim();

test('creates feature/<key-lower> from origin/main without any Jira call or token', () => {
  const { work } = makeRepo();
  const r = run(['RTRCDS-1235', '--repo-path', work]);
  assert.equal(r.code, 0, r.raw);
  assert.equal(r.json.action, 'created');
  assert.equal(r.json.branch, 'feature/rtrcds-1235');
  assert.equal(current(work), 'feature/rtrcds-1235');
});

test('a second run switches to the existing branch instead of failing', () => {
  const { work } = makeRepo();
  run(['RTRCDS-1235', '--repo-path', work]);
  sh(work, 'switch', 'main');
  const r = run(['RTRCDS-1235', '--repo-path', work]);
  assert.equal(r.json.action, 'switched');
  assert.equal(current(work), 'feature/rtrcds-1235');
});

test('--check fails on the wrong branch and names the fix, passes after the branch is made', () => {
  const { work } = makeRepo();
  const bad = run(['RTRCDS-1235', '--repo-path', work, '--check']);
  assert.equal(bad.code, 1);
  assert.equal(bad.json.reason, 'wrong_branch');
  assert.equal(bad.json.current, 'main');
  assert.match(bad.json.hint, /without --check/);
  run(['RTRCDS-1235', '--repo-path', work]);
  const good = run(['RTRCDS-1235', '--repo-path', work, '--check']);
  assert.equal(good.code, 0, good.raw);
});

test('--check changes nothing', () => {
  const { work } = makeRepo();
  run(['RTRCDS-9', '--repo-path', work, '--check']);
  assert.equal(current(work), 'main');
});

test('a dirty working tree is refused, and --force-dirty keeps the changes', () => {
  const { work } = makeRepo();
  fs.writeFileSync(path.join(work, 'a.txt'), 'changed');
  const r = run(['RTRCDS-1235', '--repo-path', work]);
  assert.equal(r.code, 1);
  assert.equal(r.json.reason, 'dirty_working_tree');
  assert.equal(current(work), 'main');
  const f = run(['RTRCDS-1235', '--repo-path', work, '--force-dirty']);
  assert.equal(f.code, 0, f.raw);
  assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'changed');
});

test('never pushes: origin has no feature branch after create', () => {
  const { dir, work } = makeRepo();
  run(['RTRCDS-1235', '--repo-path', work]);
  assert.equal(sh(path.join(dir, 'origin.git'), 'branch', '--list', 'feature/*').stdout.trim(), '');
});

test('the repo is found from the [REPO-NAME] tag of the summary through the config (no token needed)', () => {
  const { dir, work } = makeRepo();
  const home = path.join(dir, 'home'); fs.mkdirSync(path.join(home, '.tba'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tba', 'config.json'), JSON.stringify({ workspace: { roots: [dir], repoPrefix: ['hc-my-career-'] } }));
  const env = { USERPROFILE: home, HOME: home };
  const r = run(['RTRCDS-1235', '--summary', '[HC-MY-CAREER-API-EMPLOYEE] Create user API'], env);
  assert.equal(r.code, 0, r.raw);
  assert.equal(current(work), 'feature/rtrcds-1235');
  const bug = run(['RTRCDS-77', '--repo', 'hc-my-career-api-employee', '--summary', 'Login fails'], env);
  assert.equal(bug.code, 0, bug.raw);
  assert.equal(current(work), 'feature/rtrcds-77');
});

test('no summary, no repo and no repo path: refused with the fix, no guessing', () => {
  const r = run(['RTRCDS-1235']);
  assert.equal(r.code, 1);
  assert.equal(r.json.reason, 'no_summary');
  assert.match(r.json.hint, /getJiraIssue/);
});

test('an unknown base branch is reported, not hidden', () => {
  const { work } = makeRepo();
  const r = run(['RTRCDS-1235', '--repo-path', work, '--base', 'nope']);
  assert.equal(r.code, 1);
  assert.equal(r.json.reason, 'base_missing');
});
