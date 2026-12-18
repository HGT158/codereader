const { build } = require('esbuild');
const { cp, rm } = require('node:fs/promises');
const path = require('node:path');

const ignoredFoliateEntries = new Set([
  '.github',
  '.gitattributes',
  '.gitignore',
  'tests',
  'rollup',
  'rollup.config.js',
  'eslint.config.js',
  'package.json',
  'package-lock.json',
  'README.md',
  'reader.html',
  'reader.js',
]);

async function main() {
  const root = __dirname;
  const dist = path.join(root, 'dist');
  const foliateSrc = path.join(root, 'vendor', 'foliate-js');
  const foliateDist = path.join(dist, 'foliate-js');
  const common = { absWorkingDir: root, bundle: true, sourcemap: true };

  // 先清理旧的 foliate-js 产物，确保历史 .map 或无关文件不会被打包进 VSIX
  await rm(foliateDist, { recursive: true, force: true });

  await Promise.all([
    build({
      ...common,
      entryPoints: ['src/extension.ts'],
      outfile: path.join(dist, 'extension.js'),
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: ['vscode'],
    }),
    build({
      ...common,
      entryPoints: ['webview/index.ts'],
      outfile: path.join(dist, 'webview.js'),
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
    }),
    cp(foliateSrc, foliateDist, {
      recursive: true,
      filter: (src) => {
        if (src === foliateSrc) return true;
        const rel = path.relative(foliateSrc, src);
        const top = rel.split(path.sep)[0];
        if (ignoredFoliateEntries.has(top)) return false;
        if (src.endsWith('.map')) return false;
        return true;
      },
    }),
    cp(path.join(root, 'webview', 'styles', 'host.css'), path.join(dist, 'host.css')),
  ]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
