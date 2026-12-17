import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const plugin = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the public build excludes private images and any optional local files match provenance hashes', async () => {
  const info = JSON.parse(await readFile(join(plugin, 'lib/build-info.json'), 'utf8'));
  if (!info.localCharacterAssets) {
    assert.equal(info.redistribution, 'source-and-code-only');
    assert.deepEqual(info.characterHashes, {});
    for (const id of ['still','idle','run','actions']) {
      const chunk = await readFile(join(plugin, 'lib/client.character-' + id + '.js'), 'utf8');
      assert.doesNotMatch(chunk, /data:image\//);
    }
    const present = await readFile(join(plugin, 'assets/characters/dafeiyu/idle.png')).then(()=>true, e=>{if(e.code==='ENOENT')return false;throw e;});
    if (!present) return;
  }
  const recorded = JSON.parse(await readFile(join(plugin, 'assets/characters/source-hashes.json'), 'utf8')).files;
  for (const name of ['idle.png', 'idle.webp', 'run.webp', 'actions-v1.webp']) {
    const relative = 'assets/characters/dafeiyu/' + name;
    const actual = createHash('sha256').update(await readFile(join(plugin, relative))).digest('hex');
    assert.equal(actual, recorded[relative], `${name} differs from recorded provenance`);
  }
});

test('the public package command refuses an action-sheet chunk before npm pack without rebuilding product code', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'whale-package-assets-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await mkdir(join(fixture, 'scripts')); await mkdir(join(fixture, 'lib'));
  await cp(join(plugin, 'scripts/package.mjs'), join(fixture, 'scripts/package.mjs'));
  // The fixture's no-op builder leaves the deliberately contaminated files in
  // place. The real project build and lib directory are never run or changed.
  await writeFile(join(fixture, 'scripts/build.mjs'), '// Isolated fixture: no product build.\n');
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ type: 'module', name: 'dsh-whale-haven', version: '0.6.0' }));
  await writeFile(join(fixture, 'lib/build-info.json'), JSON.stringify({ localCharacterAssets: false }));
  for (const action of ['still', 'idle', 'run', 'actions']) {
    await writeFile(join(fixture, `lib/client.character-${action}.js`), `module.exports={url:${JSON.stringify(action === 'actions' ? 'data:image/webp;base64,Zml4dHVyZQ==' : '')}};`);
  }
  const result = spawnSync(process.execPath, ['scripts/package.mjs'], { cwd: fixture, encoding: 'utf8', env: { ...process.env, WHALE_LOCAL_ASSETS: '0' }, timeout: 10000 });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Public archive unexpectedly contains local character art/);
});

test('the integrated packager validates all character modes and rejects public action art or incomplete local metadata', () => {
  const result = spawnSync('python3', ['-B', '-c', String.raw`
import hashlib, importlib.util, io, json, pathlib, tarfile, tempfile, sys
spec = importlib.util.spec_from_file_location('coursework_packager', sys.argv[1])
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
assert module.CHARACTER_ACTIONS['actions-v1.webp'] == 'actions'
assert len(module.ASSETS) == 4
with tempfile.TemporaryDirectory(prefix='whale-tgz-guards-') as folder:
    def package(local=False, leak=False, raw=False, missing=False):
        info = {'version':'0.6.0', 'localCharacterAssets':local,
                'redistribution':'local-user-preview-only' if local else 'source-and-code-only',
                'characterHashes':{action:'0'*64 for action in module.CHARACTER_ACTIONS.values()} if local else {}}
        if missing: info['characterHashes'].pop('actions')
        members = {'package/package.json':json.dumps({'name':'dsh-whale-haven','version':'0.6.0'}).encode(),
                   'package/lib/build-info.json':json.dumps(info).encode()}
        for action in module.CHARACTER_ACTIONS.values():
            url = 'data:image/webp;base64,Zml4dHVyZQ==' if local or (leak and action == 'actions') else ''
            members[f'package/lib/client.character-{action}.js'] = ('module.exports={url:'+json.dumps(url)+'};').encode()
        if raw: members['package/lib/assets/actions-v1.webp'] = b'local action-sheet fixture'
        path = pathlib.Path(folder)/('local.tgz' if local else 'public.tgz')
        with tarfile.open(path, 'w:gz') as archive:
            for name, data in members.items():
                entry=tarfile.TarInfo(name);entry.size=len(data);archive.addfile(entry,io.BytesIO(data))
        data=path.read_bytes()
        record={'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data),'version':'0.6.0','destination':path.name,'localOnly':local}
        return module.inspect_package(path, record)
    def rejects(message, **options):
        try: package(**options)
        except ValueError as error: assert message in str(error),str(error)
        else: raise AssertionError('The contaminated package was accepted')
    assert package()['version']=='0.6.0'
    rejects('local character art: actions',leak=True)
    rejects('local character source image',raw=True)
    assert package(local=True)['buildInfo']['localCharacterAssets'] is True
    rejects('every whitelisted character resource',local=True,missing=True)
print('public, action-leak, raw-action-image, local and missing-action guards passed')
`, join(plugin, 'test/archive_guard.py')], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /guards passed/);
});
