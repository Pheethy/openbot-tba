#!/usr/bin/env node
// TBA: put the right repo on the feature branch of a Jira card, or check that it is on it.
// OpenBot version: it never calls Jira. The agent reads the card with the Atlassian MCP and passes the summary.
//
//   node branch.mjs <KEY> --summary "[HC-MY-CAREER-API-EMPLOYEE] Create user API"   create or switch
//   node branch.mjs <KEY> --repo hc-my-career-api-employee                          repo given by name (bug cards without a tag)
//   node branch.mjs <KEY> --repo-path C:\work\hc-my-career-api-employee             repo given by folder (no config needed)
//   add --check to only verify that the repo is on feature/<key-lower> (changes nothing, exit 1 if not)
//   add --base <branch> to pick the base, --force-dirty to branch with uncommitted changes
//
// Branch name: feature/<key in lower case>, for example feature/rtrcds-1235.
// Exit codes: 0 ok | 1 refused or failed (JSON with "reason") | 2 bad usage. Never pushes, never deletes a branch.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { resolveRepo } from './repo-map.mjs';

const exec = promisify(execFile);
const git = (repoPath, ...args) => exec('git', ['-C', repoPath, ...args], { timeout: 30000 });
const ok = (v) => v.then(() => true, () => false);

export const branchName = (key) => `feature/${key.toLowerCase()}`;

// Find the repo folder. Order: --repo-path, then --repo / the [REPO-NAME] tag of the summary through ~/.tba/config.json.
export async function resolveTarget({ key, summary, repo, repoPath }) {
  if (repoPath) {
    if (!existsSync(repoPath) || !statSync(repoPath).isDirectory()) return { ok: false, reason: 'repo_path_missing', repoPath };
    if (!(await ok(git(repoPath, 'rev-parse', '--git-dir')))) return { ok: false, reason: 'not_a_git_repo', repoPath };
    return { ok: true, repoPath: path.resolve(repoPath), repoName: path.basename(repoPath), isDb: false, title: summary || '' };
  }
  const title = repo ? `[${repo.toUpperCase()}] ${summary || ''}` : summary;
  if (!title) {
    return { ok: false, reason: 'no_summary', hint: `Read ${key} with getJiraIssue and pass its summary with --summary, or pass --repo <name> or --repo-path <folder>.` };
  }
  const cfg = await loadConfig();
  if (!cfg) return { ok: false, reason: 'no_config', hint: 'No ~/.tba/config.json. Pass --repo-path <folder> instead.' };
  const r = resolveRepo(title, cfg);
  if (!r.ok) return { ...r, hint: r.hint || 'Repo folder not found. Report it to the user; do not pick another folder.' };
  return r;
}

export async function checkBranch(opts) {
  const t = await resolveTarget(opts);
  if (!t.ok) return t;
  const expected = branchName(opts.key);
  let current = '';
  try { current = (await git(t.repoPath, 'branch', '--show-current')).stdout.trim(); } catch {}
  if (current !== expected) {
    return { ok: false, reason: 'wrong_branch', repoPath: t.repoPath, current: current || '(detached HEAD)', expected, hint: `Run branch.mjs ${opts.key} without --check before you change any file.` };
  }
  return { ok: true, action: 'on_branch', repoPath: t.repoPath, repoName: t.repoName, branch: expected, key: opts.key };
}

export async function createBranchForCard(opts) {
  const { key, base, forceDirty = false } = opts;
  const t = await resolveTarget(opts);
  if (!t.ok) return t;
  const { repoPath, repoName, isDb, title } = t;
  const branch = branchName(key);

  try { await git(repoPath, 'fetch', 'origin', '--tags'); }
  catch (err) { return { ok: false, reason: 'fetch_failed', repoPath, error: err.message }; }

  const { stdout: status } = await git(repoPath, 'status', '--porcelain');
  if (status.trim() && !forceDirty) {
    return { ok: false, reason: 'dirty_working_tree', repoPath, changes: status.trim().split('\n').length, hint: 'Ask the user: commit or stash first, or re-run with --force-dirty to stay on the current changes.' };
  }

  const chosenBase = base || (await detectBase(repoPath));
  const result = (action) => ({ ok: true, action, repoPath, repoName, isDb, branch, base: chosenBase, key, title });

  if (await ok(git(repoPath, 'rev-parse', '--verify', `refs/heads/${branch}`))) {
    await git(repoPath, 'switch', branch);
    return result('switched');
  }
  if (await ok(git(repoPath, 'rev-parse', '--verify', `refs/remotes/origin/${branch}`))) {
    await git(repoPath, 'switch', '--track', `origin/${branch}`);
    return result('tracked_remote');
  }
  try { await git(repoPath, 'switch', '-c', branch, `origin/${chosenBase}`); }
  catch (err) { return { ok: false, reason: 'base_missing', repoPath, base: chosenBase, error: err.message, hint: 'Pass --base <existing branch>.' }; }
  return result('created');
}

async function detectBase(repoPath) {
  for (const b of ['main', 'master', 'develop', 'dev']) {
    if (await ok(git(repoPath, 'rev-parse', '--verify', `refs/remotes/origin/${b}`))) return b;
  }
  return 'main';
}

// ─── CLI ──────────────────────────────────────────
if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const key = argv[0];
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (!key || key.startsWith('--')) {
    console.error('Usage: branch.mjs <KEY> (--summary "<[REPO] title>" | --repo <name> | --repo-path <folder>) [--check] [--base <branch>] [--force-dirty]');
    process.exit(2);
  }
  const opts = { key, summary: flag('--summary'), repo: flag('--repo'), repoPath: flag('--repo-path'), base: flag('--base'), forceDirty: argv.includes('--force-dirty') };
  try {
    const r = argv.includes('--check') ? await checkBranch(opts) : await createBranchForCard(opts);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  } catch (err) {
    console.error(`[⚠ NEXUS EVENT] ${err.message}`);
    process.exit(1);
  }
}
