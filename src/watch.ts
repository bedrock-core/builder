import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { realpathSync, unwatchFile, watch, watchFile } from 'node:fs';
import type { StatsListener } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildOptions, build } from './build.ts';
import { cacheDirectory } from './cache.ts';
import { sourceKey } from './compiler.ts';
import { native } from './native.ts';

type BuildResult = Awaited<ReturnType<typeof build>>;
export type WatchMessage
  = | { type: 'inputs'; files: string[] }
    | { type: 'output'; path: string }
    | { type: 'publication'; paths: readonly string[] }
    | { type: 'ready' | 'superseded' }
    | { type: 'build'; result: BuildResult }
    | { type: 'error'; message: string };

type WatchEvent = Extract<WatchMessage, { type: 'build' | 'error' }>;
const debounce = 70;
const workerPath = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './watch-worker.ts' : './watch-worker.js', import.meta.url));

function within(parent: string, child: string) {
  const path = relative(sourceKey(parent), sourceKey(child));

  return !path || (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path));
}

function internal(root: string, path: string) {
  const parts = relative(root, path).toLowerCase().split(sep);
  const local = parts.join('/');

  return local === cacheDirectory || local.startsWith(cacheDirectory + '/') || cacheDirectory.startsWith(local + '/')
    || parts.includes('.git');
}

export async function watchBuild(options: BuildOptions, report: (event: WatchEvent) => void) {
  const root = options.config ? dirname(resolve(options.config)) : process.cwd();
  const canonicalRoot = realpathSync(root);
  const external = new Map<string, StatsListener>();
  const outputs = new Set<string>();
  let publicationPaths: readonly string[] = [];
  let previousInputs = new Set<string>();
  let currentInputs = new Set<string>();
  let child: ChildProcess | undefined;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let commitTimer: ReturnType<typeof setTimeout> | undefined;
  let unresolvedEvent: ReturnType<typeof setTimeout> | undefined;
  let sourceStamp: string;
  const stopped = Promise.withResolvers<void>();
  let closing = false;

  function invalidate() {
    if (closing) {
      return;
    }

    revision += 1;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;

      if (!child) {
        start();
      }
    }, debounce);
  }

  function checkUnknownChange() {
    unresolvedEvent = undefined;
    const stamp = native.watchStamp(canonicalRoot, [...outputs, ...publicationPaths]);

    if (sourceStamp !== stamp) {
      sourceStamp = stamp;
      invalidate();
    }
  }

  const rootWatcher = watch(canonicalRoot, { recursive: true }, (event, file) => {
    if (file === null) {
      unresolvedEvent ??= setTimeout(checkUnknownChange, 20);

      return;
    }

    const path = resolve(canonicalRoot, file);
    const generated = [...outputs, ...publicationPaths].some(output => within(output, path)
      || (event === 'change' && within(path, output)));

    if (!generated && !internal(canonicalRoot, path)) {
      invalidate();
    }
  });

  function reconcile() {
    const outside = new Set<string>();

    for (const path of new Set([...previousInputs, ...currentInputs])) {
      const resolved = [path];

      try {
        resolved.push(realpathSync(path));
      } catch {
        // Polling also observes a path that does not exist yet.
      }

      for (const file of resolved) {
        if (!within(canonicalRoot, file) && !within(root, file)) {
          outside.add(file);
        }
      }
    }

    for (const [file, listener] of external) {
      if (!outside.has(file)) {
        unwatchFile(file, listener);
        external.delete(file);
      }
    }

    for (const path of outside) {
      if (!external.has(path)) {
        const listener: StatsListener = (current, previous) => {
          if (current.mtimeMs !== previous.mtimeMs || current.ctimeMs !== previous.ctimeMs
            || current.ino !== previous.ino || current.mode !== previous.mode) {
            invalidate();
          }
        };

        watchFile(path, { interval: 250, persistent: false }, listener);
        external.set(path, listener);
      }
    }
  }

  function start() {
    const building = revision;

    sourceStamp = native.watchStamp(canonicalRoot, [...outputs, ...publicationPaths]);
    currentInputs = new Set();
    const worker = fork(workerPath, [JSON.stringify(options)], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });

    worker.stdout?.pipe(process.stderr, { end: false });
    child = worker;
    let finished = false;

    worker.on('message', (raw) => {
      if (closing) {
        return;
      }

      const message = raw as WatchMessage;

      switch (message.type) {
        case 'inputs':
          message.files.forEach(path => currentInputs.add(path));
          reconcile();
          break;

        case 'output': {
          const path = within(canonicalRoot, message.path) ? message.path : resolve(canonicalRoot, relative(root, message.path));

          if (path !== canonicalRoot && within(canonicalRoot, path) && !outputs.has(path)) {
            outputs.add(path);
            sourceStamp = native.watchStamp(canonicalRoot, [...outputs, ...publicationPaths]);
          }

          break;
        }

        case 'publication':
          publicationPaths = message.paths.filter(path => within(canonicalRoot, path));
          sourceStamp = native.watchStamp(canonicalRoot, [...outputs, ...publicationPaths]);
          break;

        case 'ready':
          commitTimer = setTimeout(() => {
            if (unresolvedEvent) {
              clearTimeout(unresolvedEvent);
              checkUnknownChange();
            }

            if (worker.connected) {
              worker.send(building === revision);
            }
          }, debounce);
          break;
        case 'build':
          finished = true;
          previousInputs = currentInputs;
          reconcile();
          report(message);
          break;
        case 'error':
          finished = true;

          if (building === revision) {
            report(message);
          }

          break;
        case 'superseded':
          finished = true;
      }
    });

    function closed(message?: string) {
      if (child !== worker) {
        return;
      }

      clearTimeout(commitTimer);
      child = undefined;

      if (closing) {
        stopped.resolve();

        return;
      }

      if (!finished && building === revision) {
        report({ type: 'error', message: message ?? 'Watch worker exited before reporting a result' });
      }

      if (building !== revision && !timer) {
        start();
      }
    }

    worker.on('error', error => closed(error.message));
    worker.on('close', () => closed());
  }

  function close() {
    closing = true;
    clearTimeout(timer);
    clearTimeout(commitTimer);
    clearTimeout(unresolvedEvent);
    rootWatcher.close();

    for (const [path, listener] of external) {
      unwatchFile(path, listener);
    }

    if (child?.connected) {
      child.disconnect();
    } else if (!child) {
      stopped.resolve();
    }
  }

  const rootError = (error: Error) => {
    report({ type: 'error', message: error.message });
    close();
    process.exitCode = 1;
  };

  rootWatcher.on('error', rootError);
  process.on('SIGINT', close);
  process.on('SIGTERM', close);

  try {
    start();
    await stopped.promise;
  } finally {
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
  }
}
