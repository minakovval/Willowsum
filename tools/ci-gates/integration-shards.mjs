#!/usr/bin/env node
// The integration shards of one CI job (`api-integration` of pr-checks.yml), at the same time on one runner:
//   WS_SHARDS="1/6 2/6 3/6" WS_SHARD_DATABASE_URLS="postgres://… postgres://… postgres://…" node integration-shards.mjs
// Each shard has a PostgreSQL cluster of its own: the module roles belong to the whole cluster, and the cluster lock
// (tools/test-guards/cluster-lock.mjs) lets one run in at a time.
import { pathToFileURL } from 'node:url';
import { runParallel } from './parallel.mjs';

const words = (v) => (v ?? '').split(/\s+/).filter(Boolean);
/** The server a URL points at: two databases of one server are still one cluster. */
const server = (url) => {
  const u = new URL(url);
  return `${u.hostname}:${u.port || '5432'}`;
};

/** The tasks for runParallel; throws on a missing or repeated shard or server, so no shard is lost or waits for another. */
export function shardTasks({ WS_SHARDS, WS_SHARD_DATABASE_URLS }) {
  const shards = words(WS_SHARDS);
  const urls = words(WS_SHARD_DATABASE_URLS);
  if (shards.length === 0) throw new Error('WS_SHARDS is empty');
  const bad = shards.filter((s) => !/^[1-9]\d*\/[1-9]\d*$/.test(s));
  if (bad.length) throw new Error(`WS_SHARDS: not a shard: ${bad.join(', ')}`);
  if (new Set(shards).size !== shards.length) throw new Error('WS_SHARDS: a shard is listed twice');
  if (urls.length !== shards.length) throw new Error(`${shards.length} shards need ${shards.length} database URLs, got ${urls.length}`);
  if (new Set(urls.map(server)).size !== urls.length) throw new Error('two shards share a PostgreSQL server');
  return shards.map((shard, i) => ({
    name: shard,
    command: 'pnpm',
    args: ['--filter', '@willowsum/api', 'test:integration', `--shard=${shard}`],
    env: { DATABASE_URL: urls[i] },
  }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = (await runParallel(shardTasks(process.env))) ? 0 : 1;
}
