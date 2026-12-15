import { build, SupersededBuild } from './build.ts';
import type { BuildOptions } from './build.ts';
import type { WatchMessage } from './watch.ts';

const options = JSON.parse(process.argv[2]) as BuildOptions;
const observed = new Set<string>();
const pending = new Set<string>();
let flushTimer: NodeJS.Immediate | undefined;
const permission = Promise.withResolvers<boolean>();

process.once('message', allowed => permission.resolve(allowed === true));
process.once('disconnect', () => permission.resolve(false));
process.on('SIGINT', () => {});

function send(message: WatchMessage) {
  if (process.connected) {
    process.send?.(message);
  }
}

function flush() {
  clearImmediate(flushTimer);
  flushTimer = undefined;

  if (pending.size) {
    send({ type: 'inputs', files: [...pending] });
    pending.clear();
  }
}

function observe(paths: readonly string[]) {
  for (const path of paths) {
    if (!observed.has(path)) {
      observed.add(path);
      pending.add(path);
    }
  }

  if (pending.size && !flushTimer) {
    flushTimer = setImmediate(flush);
  }
}

try {
  const result = await build(options, {
    observe,
    output: path => send({ type: 'output', path }),
    publication: paths => send({ type: 'publication', paths }),
    beforeCommit() {
      flush();
      send({ type: 'ready' });

      return permission.promise;
    },
  });

  send({ type: 'build', result });
} catch (error) {
  flush();
  send(error instanceof SupersededBuild
    ? { type: 'superseded' }
    : { type: 'error', message: error instanceof Error ? error.message : String(error) });
} finally {
  clearImmediate(flushTimer);

  if (process.connected) {
    process.disconnect?.();
  }
}
