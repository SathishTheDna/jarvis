import chokidar, { type FSWatcher } from 'chokidar'

import { config } from './config.js'
import { enqueue, ingestPath, removePath } from './ingest.js'

/**
 * Filesystem watcher over the Root Folder (spec §5.1). chokidar fires on every
 * create/update/delete — including from Windows Explorer or the web
 * file-explorer, since all three see the same host bind-mount — and each event
 * is queued for ingestion. `ignoreInitial: false` means existing files are
 * ingested on boot (a self-healing re-scan; unchanged files are skipped by hash
 * in the pipeline). `awaitWriteFinish` avoids ingesting a half-written file.
 */
export function startWatcher(): FSWatcher {
  const watcher = chokidar.watch(config.filesRoot, {
    ignoreInitial: false,
    persistent: true,
    usePolling: config.watchUsePolling,
    interval: config.watchPollInterval,
    binaryInterval: config.watchPollInterval,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 100 },
    // Ignore dotfiles/dotfolders (e.g. .gitkeep, editor temp files).
    ignored: (target: string) => (target.split(/[\\/]/).pop() ?? '').startsWith('.'),
  })

  watcher
    .on('add', (target) => enqueue(() => ingestPath(target)))
    .on('change', (target) => enqueue(() => ingestPath(target)))
    .on('unlink', (target) => enqueue(() => removePath(target)))
    .on('error', (err) => console.error('[watcher] error:', (err as Error).message))

  console.log(
    `[watcher] watching ${config.filesRoot} for changes` +
      (config.watchUsePolling ? ` (polling every ${config.watchPollInterval}ms)` : ' (inotify)'),
  )
  return watcher
}
