import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { rules } from './ci-classify.mjs';

// The fast layer (#258, spec #255 D1): the static checks, the node tests and the component tests, run at the same time
// as one command that CI, an agent and a person run alike. Each step keeps its own output and result, so a red step is
// shown whole and the others stay green. Each step's output is also written to $LEDGER/<step>.log as it runs.
// The steps share the runner's four cores: one that `yields` runs at a lower CPU priority, so the one-thread checks
// (lint, types) keep a core each and the test runners, which spread over every core, fill what is left.
export const steps = [
  // The gate: a test file no runner discovers is named before any other step starts.
  { name: 'discovery', command: 'node scripts/check-test-discovery.mjs', gate: true },
  { name: 'docs', command: 'python3 scripts/check-design-adr.py' },
  { name: 'i18n', command: 'node scripts/check-i18n.mjs' },
  { name: 'openapi', command: 'npm_config_cache="${NPX_CACHE:-$HOME/.npm}" npx --prefer-offline --yes @redocly/cli@2.76.0 lint docs/api/openapi.yaml --extends=spec' },
  { name: 'lint', command: 'npm run lint' },
  { name: 'typecheck', command: 'npm run typecheck' },
  // Unused files, exports and dependencies (knip.json), as T3 Code checks them (#81).
  { name: 'knip', command: 'npx --no-install knip --no-progress' },
  // `npm test`'s files, offline as `npm test` runs them (#266); the flags must come before the glob.
  { name: 'node', command: 'node --import ./tests/offline.mjs --test --test-reporter=spec \'tests/**/*.test.mjs\'', yields: true },
  // Screens as components in headless Chromium (#81), in one run: the tests take seconds, so shards would only repeat
  // the install and the browser (spec #255 D2). Naming the reporters replaces Vitest's own choice, so the GitHub one that
  // marks failures on the pull request is named too when it runs there. CI's workflow brings the browser; elsewhere the
  // step installs it, after the discovery gate.
  { name: 'components', command: '{ [ "${CI:-}" = true ] || npx playwright install chromium; } && npm run test:components -- --reporter=default ${GITHUB_ACTIONS:+--reporter=github-actions}', yields: true },
];

// A step still running this long after the run began is stopped and red, and its log lists what still ran under it
// (#1635). One deadline for the whole run, so a slow gate leaves the steps after it less time, never more than the job
// has. The slowest step, components, ends in about two minutes on CI's runner; a node step of a push to main once hung for six
// hours, and its log named nothing, since a step's output is printed when it ends. The fast job's own limit leaves room
// for its setup after this one, so the listing is seen (tests/ci-fast.test.mjs).
export const stepLimit = 20 * 60 * 1000;

// What still runs in a step's session (each step leads one of its own), with how long each process has run. Linux's ps.
const listSession = pid => {
  try { return execFileSync('ps', ['-o', 'pid,ppid,etime,args', '--forest', '--sid', String(pid)], { encoding: 'utf8', timeout: 10000 }); } catch (error) { return `(ps could not list them: ${error.message})\n`; }
};
// Every process of the session, also one that moved to a process group of its own, as a browser does.
const killSession = pid => {
  try { process.kill(-pid, 'SIGKILL'); } catch {}
  try { execFileSync('pkill', ['-KILL', '-s', String(pid)], { stdio: 'ignore', timeout: 10000 }); } catch {}
};

const fatal = rules.filter(rule => rule.scope === 'fatal');
const infrastructure = output => output.split('\n').some(line => fatal.some(rule => rule.pattern.test(line)));
const seconds = started => ((Date.now() - started) / 1000).toFixed(1);

/**
 * Runs the `gate` steps, then, when they passed, every other step at once; when one failed the others are skipped. Prints each step's output when it ends. A step still running `limit` ms after the run began is stopped and red. Resolves to [{ name, result }] in step order.
 */
export async function run(list, { skip = [], env = process.env, write = text => process.stdout.write(text), limit = stepLimit } = {}) {
  const github = env.GITHUB_ACTIONS === 'true';
  const deadline = Date.now() + limit;
  const running = new Set();
  const failed = [];
  const show = (name, result, output, started, code) => {
    const header = `fast ${name}: ${result} (${seconds(started)} s)`;
    const text = output.endsWith('\n') || !output ? output : `${output}\n`;
    if (result === 'success') write(github ? `::group::${header}\n${text}::endgroup::\n` : `${header}\n${text}`);
    // A red step's output waits for the end, so the job's last lines are the failure (scripts/ci-classify.mjs reads them).
    else failed.push((infrastructure(output) ? '0' : '1') + (github ? `::error title=fast ${name}::${name} failed (exit ${code}); its output is in the log below\n` : '') + `${header}\n${text}`);
  };
  const stop = () => { for (const child of running) try { process.kill(-child.pid, 'SIGTERM'); } catch {} };
  process.once('SIGINT', stop).once('SIGTERM', stop);
  const start = ({ name, command, yields }) => {
    if (skip.includes(name)) return { name, result: 'skipped' };
    write(`fast ${name}: started\n`);
    const started = Date.now();
    const chunks = [];
    // Written as it arrives: a step that hangs until the job's time limit still leaves its log for the ledger upload.
    let log = env.LEDGER ? createWriteStream(`${env.LEDGER}/${name}.log`) : null;
    log?.on('error', () => { log = null; });
    // A group of its own, so a stop reaches what npm and npx start under it.
    const child = spawn(yields ? 'nice' : 'bash', [...(yields ? ['-n', '10', 'bash'] : []), '-c', command], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    running.add(child);
    // A step that cannot be started (no shell, no processes left) is red with the reason, like one that failed.
    child.on('error', error => chunks.push(Buffer.from(`${error.message}\n`)));
    const keep = chunk => { chunks.push(chunk); log?.write(chunk); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    return new Promise(resolve => {
      // Set once the step outlived its limit: the note that opens its output, and the reason it is red.
      let pastLimit = '';
      let ended = false;
      let grace;
      const end = (code, signal) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        clearTimeout(grace);
        running.delete(child);
        const result = pastLimit ? 'failure' : code === 0 ? 'success' : signal ? 'cancelled' : 'failure';
        const output = pastLimit + Buffer.concat(chunks).toString();
        const settle = () => { show(name, result, output, started, pastLimit ? 'its limit' : code ?? signal); resolve({ name, result }); };
        // A step is settled once its log file is closed, so nothing writes into the ledger folder after the run returns.
        if (log) { log.once('close', settle); log.end(); } else settle();
      };
      child.on('close', end);
      // Past its limit the step's whole session is killed. A process that left the session can still hold the step's
      // output open, so the step ends a moment later whether or not its output has closed.
      const timer = setTimeout(() => {
        pastLimit = `fast ${name}: still running ${Math.round(limit / 1000)} s after the run began, its limit: stopped. What ran under it:\n${listSession(child.pid)}Its output until then:\n`;
        log?.write(pastLimit);
        killSession(child.pid);
        grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); end(null, 'SIGKILL'); }, 2000);
      }, Math.max(0, deadline - Date.now()));
    });
  };
  const gates = new Map(list.filter(step => step.gate).map(step => [step.name, start(step)]));
  const open = Promise.all(gates.values()).then(done => done.every(({ result }) => result === 'success' || result === 'skipped'));
  const results = await Promise.all(list.map(step => gates.get(step.name)
    ?? open.then(passed => (passed ? start(step) : { name: step.name, result: 'skipped' }))));
  process.off('SIGINT', stop).off('SIGTERM', stop);
  write(results.map(({ name, result }) => `fast ${name}: ${result}\n`).join(''));
  // Infrastructure-looking failures first, so a real one, if any, is what the job ends on.
  for (const text of failed.sort((a, b) => a[0].localeCompare(b[0]))) write(text.slice(1));
  return results;
}

/** The steps `--only` names, in table order, with the gate before them. */
export const choose = (list, only) => (only ? list.filter(step => step.gate || only.includes(step.name)) : list);

/** The fast job's `steps` output, which `check` lists (scripts/ci-verdict.mjs). */
export const outputLine = results => `steps=${results.map(({ name, result }) => `${name}=${result}`).join(' ')}`;

async function main(argv) {
  const { values, positionals: [ledger] } = parseArgs({ args: argv, allowPositionals: true, options: { skip: { type: 'string', multiple: true, default: [] }, only: { type: 'string', multiple: true } } });
  if (!ledger) throw new Error('usage: node scripts/ci-fast.mjs <ledger folder> [--skip <step>]... [--only <step>]...');
  const unknown = [...values.skip, ...(values.only ?? [])].filter(name => !steps.some(step => step.name === name));
  if (unknown.length) throw new Error(`no such step: ${unknown.join(', ')}`);
  mkdirSync(ledger, { recursive: true });
  const list = choose(steps, values.only);
  const results = await run(list, { skip: values.skip, env: { ...process.env, LEDGER: ledger } });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${outputLine(results)}\n`);
  process.exitCode = results.every(({ result }) => result !== 'failure' && result !== 'cancelled') ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
