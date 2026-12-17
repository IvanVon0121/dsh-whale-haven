import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
export async function loadDomain(name) {
  const result = await build({ entryPoints: [fileURLToPath(new URL(`../src/domain/${name}.ts`, import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false, target: 'node24', logLevel: 'silent' });
  return await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
