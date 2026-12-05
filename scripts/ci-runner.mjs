import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { stackPortRange } from '../tests/lane.mjs';

// What holds a port in the range every lane's stack binds (tests/lane.mjs): its sockets (`ss`, with their processes where
// sudo allows) and the containers that publish one (#1621). A stack that does not start prints it (scripts/local-db.sh),
// so a port taken again names its holder in the job's log.
//   node scripts/ci-runner.mjs holders

/**
 * The lines of `ss -Htanpu` and of `docker ps -a --format '{{.Names}} {{.Ports}}'` that hold a port in the range; null is
 * a listing whose command did not run.
 */
export function portHolders({ sockets, containers }, range = stackPortRange) {
 const [low, high] = range.split('-').map(Number);
 const inside = (first, last = first) => first <= high && last >= low;
 // A socket's own address is its fifth column, the port after its last colon.
 const heldSockets = sockets?.split('\n').filter(line => {
  const port = line.trim().split(/\s+/)[4]?.match(/:(\d+)$/)?.[1];
  return port !== undefined && inside(Number(port));
 });
 // A published port reads host:port->container, or host:first-last->container for a range.
 const heldContainers = containers?.split('\n').filter(line =>
  [...line.matchAll(/:(\d+)(?:-(\d+))?->/g)].some(([, first, last]) => inside(Number(first), Number(last ?? first))));
 const section = (name, lines, command) => !lines ? [`${name}: unknown, ${command} did not run`]
  : lines.length ? [`${name}:`, ...lines.map(line => `  ${line}`)] : [`${name}: none`];
 return [`what holds a port in ${range}:`, ...section('sockets', heldSockets, 'ss'),
  ...section('containers', heldContainers, 'docker ps'), ''].join('\n');
}

// A listing that does not answer within 20 s counts as not run: the evidence never holds a job up.
const output = (command, args) => {
 const run = spawnSync(command, args, { encoding: 'utf8', timeout: 20_000 });
 return run.status === 0 ? run.stdout : null;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const command = process.argv.slice(2).join(' ');
 if (command === 'holders') {
  // Another user's process is named only to root; sudo is asked never to prompt.
  const sockets = output('sudo', ['-n', 'ss', '-Htanpu']) ?? output('ss', ['-Htanpu']);
  const containers = output('docker', ['ps', '-a', '--format', '{{.Names}} {{.Ports}}']);
  process.stdout.write(portHolders({ sockets, containers }));
 } else {
  console.error('usage: node scripts/ci-runner.mjs holders');
  process.exitCode = 2;
 }
}
