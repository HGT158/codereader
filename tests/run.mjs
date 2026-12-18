import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(testsDir);

const entries = (await readdir(testsDir))
  .filter(name => name.endsWith('.test.ts'))
  .map(name => path.join(testsDir, name));

if (entries.length === 0) {
  process.exit(0);
}

const outDir = await mkdtemp(path.join(tmpdir(), 'codereader-test-build-'));
try {
  await build({
    absWorkingDir: rootDir,
    entryPoints: entries,
    outdir: outDir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: 'inline',
  });

  const builtFiles = (await readdir(outDir))
    .filter(name => name.endsWith('.js'))
    .map(name => path.join(outDir, name));

  const result = spawnSync(process.execPath, ['--test', ...builtFiles], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
