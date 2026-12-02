const { build } = require('esbuild');
const { cp } = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const root = __dirname;
  const dist = path.join(root, 'dist');
  const common = { absWorkingDir: root, bundle: true, sourcemap: true };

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
    cp(path.join(root, 'vendor', 'foliate-js'), path.join(dist, 'foliate-js'), {
      recursive: true,
    }),
    cp(path.join(root, 'webview', 'styles', 'host.css'), path.join(dist, 'host.css')),
  ]);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
