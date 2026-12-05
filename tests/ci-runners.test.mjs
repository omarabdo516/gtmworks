import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { ephemeralPorts, maxLanes, portOf, stackPortRange, stackPorts } from './lane.mjs';
import { portHolders } from '../scripts/ci-runner.mjs';

// Every job runs on GitHub's free standard runners (#37, decision 0038): the PC runs no gtmworks job any more (#334).
// The old runner's name is assembled from pieces so this file does not match a search for it.
const piece = (...parts) => parts.join('');

const dir = '.github/workflows';
const workflows = readdirSync(dir).filter(name => /\.ya?ml$/.test(name))
 .map(name => ({ path: `${dir}/${name}`, text: readFileSync(`${dir}/${name}`, 'utf8') }))
 .map(file => ({ ...file, yaml: load(file.text) }));
const jobs = workflows.flatMap(({ path, yaml }) => Object.entries(yaml.jobs ?? {}).map(([name, job]) => ({ path, name, job, yaml })));
const ci = workflows.find(file => file.path === `${dir}/ci.yml`).yaml;


function triggers(yaml) {
 // js-yaml reads `on` as a string key; a YAML 1.1 parser would read it as true.
 const on = yaml.on ?? yaml[true];
 if (typeof on === 'string') return [on];
 if (Array.isArray(on)) return on;
 return Object.keys(on ?? {});
}

test('the scan sees every workflow', () => {
 const paths = workflows.map(file => file.path);
 for (const path of ['ci.yml', 'design-compare.yml', 'release.yml', 'release-tag.yml']) assert.ok(paths.includes(`${dir}/${path}`), path);
});

test('no workflow names the paid runner', () => {
 const pattern = new RegExp(piece('ubi', 'cloud'), 'i');
 for (const { path, text } of workflows) assert.equal(pattern.test(text), false, path);
});

test('every job runs on a GitHub-hosted ubuntu-latest runner', () => {
 for (const { path, yaml } of workflows) assert.ok(Object.keys(yaml.jobs ?? {}).length > 0, `${path} has jobs`);
 for (const job of jobs) assert.equal(job.job['runs-on'], 'ubuntu-latest', `${job.path} ${job.name}`);
});

// Hermes and T3 Code keep no CI ledger, health report, cross-runner proof or PC routing, so neither does gtmworks (#334).
test('no ledger, CI health, lane-proof or PC-routing job is left, nor the scripts behind them (#334)', () => {
 const names = jobs.map(({ path, name }) => `${path} ${name}`);
 for (const removed of ['ledger', 'lane-proof', 'lane-proof-compare']) assert.ok(!names.includes(`${dir}/ci.yml ${removed}`), removed);
 assert.ok(!workflows.some(({ path }) => path === `${dir}/ci-health.yml`), 'ci-health.yml');
 for (const { path, text } of workflows) {
  for (const word of ['CI_RUNNER', 'ci-ledger.mjs', 'ledger-', 'ci-health', 'lane-proof', 'move-ports', 'ci-runner.mjs cleanup', 'ci-runner.mjs lanes']) {
   assert.equal(text.includes(word), false, `${path} names ${word}`);
  }
 }
 for (const path of ['scripts/ci-ledger.mjs', 'scripts/ci-ledger-node.mjs', 'scripts/ci-health.mjs']) assert.equal(existsSync(path), false, path);
 assert.doesNotMatch(readFileSync('ci.sh', 'utf8'), /lane-proof|self-hosted/);
});

test('the release and publish workflows run on ubuntu-latest', () => {
 const release = jobs.filter(({ path }) => [`${dir}/release.yml`, `${dir}/release-tag.yml`].includes(path));
 assert.ok(release.length >= 2);
 for (const { path, name, job } of release) assert.equal(job['runs-on'], 'ubuntu-latest', `${path} ${name}`);
});

test('no workflow runs on pull_request_target', () => {
 for (const { path, text, yaml } of workflows) {
  assert.equal(triggers(yaml).includes('pull_request_target'), false, path);
  assert.equal(text.includes('pull_request_target'), false, path);
 }
});

test('a workflow a pull request starts reads no secret but GITHUB_TOKEN', () => {
 const pullRequest = workflows.filter(({ yaml }) => triggers(yaml).includes('pull_request'));
 assert.ok(pullRequest.some(file => file.path === `${dir}/ci.yml`), 'ci.yml runs on pull_request');
 const secret = /\bsecrets\b(?!\.GITHUB_TOKEN\b)/;
 for (const { path, text } of pullRequest) {
  const found = text.split('\n').flatMap((line, index) => secret.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : []);
  assert.deepEqual(found, [], path);
 }
});

// The local Supabase stack starts through ci.sh (database, images, integration, budgets) or
// scripts/local-db.sh.
const startsSupabase = step => /\bci\.sh\b.*\b(database|images|integration|budgets)\b|\blocal-db\.sh\b/.test(step.run ?? '');
const supabaseJobs = jobs.filter(({ job }) => (job.steps ?? []).some(startsSupabase));
const label = ({ path, name }) => `${path} ${name}`;

test('the jobs that start the local Supabase stack are found', () => {
 for (const name of [`${dir}/ci.yml database`, `${dir}/ci.yml integration`, `${dir}/ci.yml budgets`]) {
  assert.ok(supabaseJobs.map(label).includes(name), name);
 }
});

// A port the kernel hands an outgoing connection, or Docker a container published without a host port, can be held by
// a socket the hosted runner's agents opened before the job started, and Docker cannot bind it then (#1621): every
// stack port lies below that range, where nothing on the runner is given one, and no job reserves ports any more.
test('every port the stack and each of its lanes binds lies below the kernel\'s range for outgoing connections (#1621)', () => {
 const [low, high] = stackPortRange.split('-').map(Number);
 const [ephemeral] = ephemeralPorts.split('-').map(Number);
 assert.ok(low >= 1024 && high < ephemeral, `${stackPortRange} below ${ephemeralPorts}`);
 // scripts/local-db.sh moves every one of these lines by 100 per lane.
 const lines = [...readFileSync('supabase/config.toml', 'utf8').matchAll(/^(?:port|shadow_port) = (\d+)$/gm)].map(match => Number(match[1]));
 assert.equal(lines.length, Object.keys(stackPorts).length);
 const inside = port => port >= low && port <= high;
 for (let n = 0; n < maxLanes; n++) {
  for (const port of lines) assert.ok(inside(port + 100 * n), `${port + 100 * n} (lane ${n}) in ${stackPortRange}`);
  for (const role of Object.keys(stackPorts)) assert.ok(inside(portOf(role, n)), `${role} of lane ${n} in ${stackPortRange}`);
 }
});

test('no job reserves ports or changes the runner\'s port range: the stack needs neither (#1621)', () => {
 for (const { path, text } of workflows) assert.doesNotMatch(text, /ip_local_(reserved_ports|port_range)/, path);
});

test('the scripts accept exactly the lanes tests/lane.mjs names ports for', () => {
 const accepted = (file, variable) => {
  const pattern = new RegExp(readFileSync(file, 'utf8').match(new RegExp(`\\[\\[ \\$${variable} =~ (\\S+) \\]\\]`))[1]);
  return Array.from({ length: 12 }, (_, n) => n).filter(n => pattern.test(String(n)));
 };
 const from = (first, last) => Array.from({ length: last - first + 1 }, (_, n) => first + n);
 assert.deepEqual(accepted('scripts/local-db.sh', 'lane'), from(0, maxLanes - 1));
 assert.deepEqual(accepted('scripts/web.sh', 'lane'), from(0, maxLanes - 1));
 assert.deepEqual(accepted('ci.sh', 'lanes'), from(1, maxLanes));
});

const script = resolve('scripts/ci-runner.mjs');
const cli = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('the command line prints the holders, and refuses what it does not know', () => {
 assert.match(cli(['holders']).stdout, new RegExp(`^what holds a port in ${stackPortRange}:\n`));
 for (const args of [['reserved-ports'], ['lanes', 'github-hosted'], ['move-ports', '640'], ['cleanup'], ['prune']]) assert.equal(cli(args).status, 2, args.join(' '));
});

// What holds a port in the stack's range (#1621): a socket or a container, named when a stack does not start.
test('the holders of the stack\'s ports are the sockets and containers inside its range', () => {
 const sockets = [
  'tcp   LISTEN 0      4096         0.0.0.0:24322      0.0.0.0:*     users:(("docker-proxy",pid=4521,fd=7))',
  'tcp   ESTAB  0      0          10.1.0.20:24522  140.82.112.21:443   users:(("Runner.Worker",pid=2215,fd=310))',
  'tcp   ESTAB  0      0          10.1.0.20:41234  140.82.112.21:443   users:(("Runner.Worker",pid=2215,fd=311))',
  'tcp   LISTEN 0      4096       127.0.0.1:3000       0.0.0.0:*     users:(("node",pid=90,fd=20))',
  'udp   UNCONN 0      0               [::]:24929         [::]:*     users:(("someone",pid=7,fd=3))',
  'tcp   ESTAB  0      0          127.0.0.1:5432     127.0.0.1:24530',
 ].join('\n');
 const containers = [
  'supabase_db_repo 0.0.0.0:24322->5432/tcp',
  'supabase_rest_repo 3000/tcp',
  'some_tool 0.0.0.0:24519-24521->80-82/tcp',
  'elsewhere 0.0.0.0:8080->80/tcp, 0.0.0.0:32769->9000/tcp',
  '',
 ].join('\n');
 assert.equal(portHolders({ sockets, containers }), [
  `what holds a port in ${stackPortRange}:`,
  'sockets:',
  '  tcp   LISTEN 0      4096         0.0.0.0:24322      0.0.0.0:*     users:(("docker-proxy",pid=4521,fd=7))',
  '  tcp   ESTAB  0      0          10.1.0.20:24522  140.82.112.21:443   users:(("Runner.Worker",pid=2215,fd=310))',
  '  udp   UNCONN 0      0               [::]:24929         [::]:*     users:(("someone",pid=7,fd=3))',
  'containers:',
  '  supabase_db_repo 0.0.0.0:24322->5432/tcp',
  '  some_tool 0.0.0.0:24519-24521->80-82/tcp',
  '',
 ].join('\n'));
 assert.equal(portHolders({ sockets: '', containers: '' }), `what holds a port in ${stackPortRange}:\nsockets: none\ncontainers: none\n`);
 assert.equal(portHolders({ sockets: null, containers: null }),
  `what holds a port in ${stackPortRange}:\nsockets: unknown, ss did not run\ncontainers: unknown, docker ps did not run\n`);
});

// The failure path itself: scripts/local-db.sh with a `supabase start` that cannot bind its database's port, a `sudo`
// that may not run without a password, and the runner's sockets and containers.
test('a stack that does not start says what holds the stack\'s ports (#1621)', t => {
 const bin = mkdtempSync(join(tmpdir(), 'gtmworks-holders-'));
 t.after(() => rmSync(bin, { recursive: true, force: true }));
 const tool = (name, body) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
 tool('npx', 'echo \'failed to bind host port 0.0.0.0:24322/tcp: address already in use\' >&2; exit 3');
 tool('sudo', 'exit 1');
 tool('ss', '[[ $* == -Htanpu ]] && echo \'tcp ESTAB 0 0 10.1.0.20:24322 140.82.112.21:443 users:(("Runner.Worker",pid=2215,fd=310))\'');
 tool('docker', 'case $1 in volume) exit 1;; ps) echo \'other 0.0.0.0:24324->8025/tcp\';; esac');
 const run = spawnSync('bash', ['scripts/local-db.sh'], { env: { ...process.env, LANE: '0', PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
 assert.equal(run.status, 3, 'the CLI\'s own exit status');
 assert.match(run.stderr, /address already in use/);
 assert.match(run.stdout, new RegExp([
  `what holds a port in ${stackPortRange}:`, 'sockets:',
  '  tcp ESTAB 0 0 10\\.1\\.0\\.20:24322 140\\.82\\.112\\.21:443 users:\\(\\("Runner\\.Worker",pid=2215,fd=310\\)\\)',
  'containers:', '  other 0\\.0\\.0\\.0:24324->8025/tcp', ''].join('\n')));
});
