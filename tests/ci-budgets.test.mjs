import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';

// Every job has a time limit (#1635). A job of the full check has a ceiling for a hang, not a limit near its own minutes:
// at least 30 minutes, which is more than twice the slowest green run of any of its jobs on main (the install areas, 13
// minutes, runs 46802213098 to 47526002227), so a slow run is never cancelled (#1558, Omar, 2026-12-04: a limit of one and
// a half times a job's minutes, #410, ended healthy install areas at 12 minutes and emptied the merge queue, #1446). Without
// any limit GitHub's own, 360 minutes, applied: on 2026-12-05 a hung `fast` job of a push to main held every later push
// to main behind it in the run's concurrency group for six hours, and a hung job in a group of the merge queue would hold
// every pull request behind it as long (#1635).
const hangCeiling = 30;
const githubLimit = 360;
// What the full check runs. `budgets` and `install-measure` are not part of it: they run on main and on a manual run.
// `supabase-images` is not part of it either: it only warms a cache, never fails a run, and after a cache-key change it
// pulls every Supabase image, so its limit is not one of the check's.
const fullCheck = ['changes', 'fast', 'image', 'database', 'integration', 'chat-open', 'cloud-verify', 'install', 'check'];

const text = readFileSync('.github/workflows/ci.yml', 'utf8');
const { jobs } = load(text);

test('check needs only jobs of the full check, and every job of the full check is in the workflow', () => {
  for (const name of fullCheck) assert.ok(jobs[name], `${name} is a job of the full check`);
  for (const name of [...(jobs.check.needs ?? []), 'check']) assert.ok(fullCheck.includes(name), `${name} is a job of the full check`);
});

test('every job has a time limit, so a hung job fails in minutes, not after GitHub\'s six hours', () => {
  for (const [name, job] of Object.entries(jobs)) {
    const limit = job['timeout-minutes'];
    assert.ok(Number.isInteger(limit), `${name} carries a time limit`);
    assert.ok(limit < githubLimit, `${name}'s limit is shorter than GitHub's own`);
  }
});

test('a job of the full check has a ceiling for a hang, never a limit near its own time, and no workflow step has one', () => {
  for (const name of fullCheck) {
    assert.ok(jobs[name]['timeout-minutes'] >= hangCeiling, `${name}'s limit is at least ${hangCeiling} minutes, so a slow run is not cancelled`);
    for (const [index, step] of (jobs[name].steps ?? []).entries()) assert.equal(step['timeout-minutes'], undefined, `${name}: step ${index + 1} carries no time limit`);
  }
});

// The jobs that are no part of the full check keep their own limits: none of them can turn `check` red.
test('the jobs outside the full check keep their own limits', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(jobs).filter(([name]) => !fullCheck.includes(name)).map(([name, job]) => [name, job['timeout-minutes']])),
    { 'supabase-images': 15, budgets: 25, 'flaky-record': 5, 'install-measure': 90 },
  );
});

test('the Supabase images cache job is no part of the full check: it never fails a run, so its limit is its own', () => {
  const images = jobs['supabase-images'];
  assert.equal(images['continue-on-error'], true, 'it cannot fail a run');
  assert.equal(fullCheck.includes('supabase-images'), false, 'check does not wait for it');
  assert.equal(jobs.check.needs.includes('supabase-images'), false, 'the required check needs no cache job');
  // A cache-key change pulls every image, so 3 minutes would time it out and its cache would never be saved.
  assert.equal(images['timeout-minutes'], 15, 'a key change has time to pull and save every image');
});


// #1222: CI is described in one place, docs/testing.md, and a number the workflow sets is written only in the workflow,
// beside the run it was measured on. The places that describe CI copy no time limit and no shard count.
test('no document that describes CI copies a time limit or the shard count the workflow sets', () => {
  const docs = ['docs/testing.md', 'docs/agents/checks.md', 'docs/agents/cloud-verify.md', 'AGENTS.md'];
  const shards = jobs.integration.strategy.matrix.shard.length;
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  for (const path of docs) {
    const doc = readFileSync(path, 'utf8');
    assert.doesNotMatch(doc, /^\|\s*Job\s*\|.*\|\s*Limit\s*\|$/m, `${path} keeps no table of time limits`);
    assert.doesNotMatch(doc, /timeout-minutes/, `${path} names no job's timeout`);
    assert.doesNotMatch(doc.replace(/\ball (?=\w+ shards)/gi, ''), new RegExp(`--shard=[^\\s\`]*/${shards}\\b|\\b(${[shards, words[shards]].filter(Boolean).join('|')}) shards\\b`, 'i'), `${path} copies no shard count`);
    for (const [name, job] of Object.entries(jobs)) {
      const limit = job['timeout-minutes'];
      if (limit === undefined) continue;
      assert.doesNotMatch(doc.replace(/\ball (?=\w+ shards)/gi, ''), new RegExp(`\`${name}\`[^\\n.]*?\\b${limit} min`), `${path} copies ${name}'s limit`);
    }
  }
  // The workflow's header and the other two places point at the one description.
  assert.match(text.split('\nname: CI\n')[0], /docs\/testing\.md, "What runs when"/);
  for (const path of ['docs/agents/checks.md', 'docs/agents/cloud-verify.md']) assert.match(readFileSync(path, 'utf8'), /`docs\/testing\.md`, "What runs when"/, path);
});
