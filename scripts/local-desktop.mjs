import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// All profile, package-manager, and Electron state stays in this disposable home.
const home = resolve(process.env.WHALE_DSH_HOME ?? join(homedir(), '.lab2-whale-haven'));
const profile = 'whale-haven';
const userData = join(home, 'desktop-user-data');
// WHALE_DSH_APP points to the macOS application bundle or the installed desktop executable.
const mac = process.platform === 'darwin';
const defaultPath = mac ? '/Applications/DSH Desktop.app'
  : process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'DSH Desktop', 'DSH Desktop.exe')
    : '/opt/DSH Desktop/dsh-desktop';
const app = resolve(process.env.WHALE_DSH_APP || defaultPath);
const executable = mac ? join(app, 'Contents/MacOS/DSH Desktop') : app;
const resources = mac ? join(app, 'Contents/Resources/app') : join(dirname(executable),'resources','app');
const cli = join(resources, 'lib/desktop-cli.js');
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profileDir = join(home, 'profiles', profile);
const selection = join(userData, 'profile-selection/state.json');
const exists = path => access(path).then(() => true, () => false);
const env = { ...process.env, DSH_HOME: home, WHALE_PROFILE_LABEL: profile, DSH_TELEMETRY_DISABLED: '1' };
delete env.ELECTRON_RUN_AS_NODE;
// Native verification imports SDK modules in this process as well as children.
process.env.DSH_HOME = home;
process.env.DSH_TELEMETRY_DISABLED = '1';

function sanitized(line) {
  return line.replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/(https?:\/\/)[^\s/:@]+:[^\s@]+@/gi, '$1[redacted]@')
    .replace(/([?&](?:token|key|auth|access_token|secret)=)[^\s&]+/gi, '$1[redacted]')
    .replace(/(authorization\s*[:=]\s*)(?:Bearer\s+)?[^\s,}]+/gi, '$1[redacted]')
    .replace(/((?:"|')?(?:apiKey|api_key|accessToken|refreshToken|password|secret)(?:"|')?\s*[:=]\s*["'])[^"']*/gi, '$1[redacted]');
}
async function run(args, { environment = env, capture = false, log } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env: environment, cwd: project,
      stdio: capture || log ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let stdout = '', stderr = '';
    if (capture) {
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => stdout += chunk);
      child.stderr.on('data', chunk => stderr += chunk);
    }
    const output = log ? createWriteStream(log, { flags: 'w', mode: 0o600 }) : undefined;
    if (output) for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      let remainder = '';
      const write = line => { const clean = sanitized(line); output.write(`${clean}\n`); process.stdout.write(`${clean}\n`); };
      stream.on('data', chunk => {
        const lines = (remainder + chunk).split('\n'); remainder = lines.pop() ?? '';
        lines.forEach(write);
      });
      stream.on('end', () => { if (remainder) write(remainder); });
    }
    child.on('error', reject);
    child.on('close', (code, terminationSignal) => {
      output?.end();
      if (code === 0) resolve(stdout);
      else reject(new Error(`DSH exited ${terminationSignal ?? code}${capture ? `: ${stderr.trim()}` : ''}`));
    });
  });
}
async function packagedCli(args, options = {}) {
  return run([cli, ...args], { ...options,
    environment: { ...(options.environment ?? env), ELECTRON_RUN_AS_NODE: '1' } });
}
async function validateInstallation() {
  if (!await exists(executable) || !await exists(cli)) {
    throw new Error('未找到兼容的 DSH Desktop 2.0.16。请检查安装路径或设置 WHALE_DSH_APP。当前路径为 ' + app);
  }
  const manifest = JSON.parse(await readFile(join(resources, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'));
  if (manifest.version !== '0.2.0-rc.1') throw new Error(`This plugin targets DSH 0.2.0-rc.1; installed DSH is ${manifest.version}.`);
}
async function profileManager() {
  return import(pathToFileURL(join(resources, 'lib/profile-manager.js')).href);
}
async function init() {
  await mkdir(home, { recursive: true });
  if (!await exists(join(profileDir, 'package.json'))) {
    const composition = await packagedCli(['--profile', profile, '--from-default-profile', 'web', '--dump-default-config'], { capture: true });
    await writeFile(join(home, 'shipped-profile.yml'), composition);
  }
  const manager = await profileManager();
  const summary = manager.listDesktopProfiles(home).find(item => item.name === profile);
  if (!summary?.webCapable || summary.problem) throw new Error(`The isolated profile is not Desktop-capable: ${summary?.problem ?? 'missing base/web bundles'}`);
  // Use the Desktop's own validated, atomic selection-state writer.
  manager.selectDesktopProfile(selection, home, profile);
  console.log(`Prepared isolated Desktop profile: ${profileDir}`);
}
async function install(tarball, extra = []) {
  if (!tarball) {
    const {version} = JSON.parse(await readFile(join(project,'package.json'),'utf8'));
    tarball = join(project, 'artifacts', 'dsh-whale-haven-' + version + '.tgz');
  }
  if (!tarball || !tarball.endsWith('.tgz')) throw new Error('Usage: node scripts/local-desktop.mjs install /absolute/path/dsh-whale-haven-<version>.tgz');
  const archive = resolve(tarball);
  if (!(await stat(archive)).isFile()) throw new Error('The plugin archive must be a regular .tgz file.');
  const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
  const archives = join(home, 'archives'); await mkdir(archives, { recursive: true });
  const staged = join(archives, `dsh-whale-haven-${digest}.tgz`);
  if (!await exists(staged)) await copyFile(archive, staged);
  const recordPath=join(home,'install-record.json');
  const previous=await readFile(recordPath,'utf8').then(JSON.parse,()=>undefined);
  if(previous?.sha256===digest && await exists(join(profileDir,'node_modules/dsh-whale-haven/lib/index.js'))){console.log('This exact archive is already installed in whale-haven; no duplicate installation.');return;}
  await packageCommand(['add', staged, '--offline', ...extra]);
  await access(join(profileDir, 'node_modules/dsh-whale-haven/lib/index.js'));
  await writeFile(recordPath,JSON.stringify({sha256:digest,archive:staged,installedAt:new Date().toISOString()},null,2),{mode:0o600});
  console.log('鲸归小屋已安装。');
}
async function packageCommand(args) {
  await init();
  const runtimeModule = await import(pathToFileURL(join(resources, 'lib/desktop-runtime-environment.js')).href);
  const electronVersion = (await run(['-p', 'process.versions.electron'], { capture: true,
    environment: { ...env, ELECTRON_RUN_AS_NODE: '1' } })).trim();
  const packageEnv = { ...env, npm_config_userconfig: join(home, 'empty.npmrc'),
    npm_config_globalconfig: join(home, 'empty.npmrc'), npm_config_cache: join(home, 'npm-cache') };
  await writeFile(packageEnv.npm_config_userconfig, '');
  const runtime = runtimeModule.installDesktopPnpmRuntime({ platform: process.platform,
    appExecutable: executable, pnpmBinPath: join(resources, 'node_modules/pnpm/bin/pnpm.cjs'),
    electronVersion, stateDir: join(home, 'runtime-commands'), environment: packageEnv });
  try {
    await packagedCli(['plugin', '--profile', profile, ...args,
      ...(args[0]==='add'?[`--cpu=${process.arch}`,`--os=${process.platform}`,'--registry=https://registry.npmjs.org']:[]), '--force=false',
      `--store-dir=${join(home, 'pnpm-store')}`, `--config.cacheDir=${join(home, 'pnpm-cache')}`,
      '--reporter=append-only'], { environment: packageEnv });
  } finally { runtime.dispose(); }
}
async function launch(workspace = project) {
  const cwd = resolve(workspace);
  if (!(await stat(cwd)).isDirectory()) throw new Error('Choose an existing workspace directory.');
  await init();
  console.log(`Launching isolated Desktop; data directory: ${userData}`);
  // Electron 44 applies this switch before its main script resolves userData:
  // https://github.com/electron/electron/blob/v44.0.0/shell/app/electron_main_delegate.cc#L233
  const args = [`--user-data-dir=${userData}`, `--dsh-desktop-workspace=${cwd}`];
  await writeFile(join(home, 'launch-record.json'), JSON.stringify({ home, profile, userData,
    workspace: cwd, executable, args, startedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  await run(args, { log: join(home, 'launch-sanitized.log') });
}
async function verify() {
  await init();
  const requireProfile=createRequire(join(profileDir,'package.json'));
  const requireDesktop=createRequire(join(resources,'package.json'));
  const {installProfilePackageResolver}=await import(pathToFileURL(join(resources,'lib/module-resolution.js')).href);
  const release=installProfilePackageResolver(pathToFileURL(join(profileDir,'package.json')).href);const fibers=[];
  try {
    const packageEntry=requireProfile.resolve('dsh-whale-haven');
    if(!(await realpath(packageEntry)).startsWith((await realpath(profileDir)) + sep))throw new Error('Verification must use the installed tgz outside source.');
    const sdk=name=>import(pathToFileURL(requireDesktop.resolve(`@deepseek-ai/${name}`)).href);
    const [{Context},{SessionStore},{TypertRegistry},{TypertGatewayService},plugin,{TYPERT}]=await Promise.all([sdk('cordis'),sdk('dsh-session'),sdk('dsh-typert-registry'),sdk('dsh-api-gateway'),import(pathToFileURL(packageEntry).href),import(pathToFileURL(requireProfile.resolve('dsh-whale-haven/typert')).href)]);
    const ctx=new Context();for(const def of [SessionStore,TypertRegistry,TypertGatewayService])fibers.push(await ctx.plugin(def,{}));
    const main=ctx.sessions.create('whale-installed-verification');const originalSeq=main.seq;
    fibers.push(await ctx.plugin({inject:['typert'],apply(c){c.typert.register(TYPERT);}}));
    const dataDir=join(home,'installed-verification-private');
    // SDK verification is offline; the real profile owns its single daily forecast.
    const setup=new plugin.WhaleEngine(dataDir);await setup.init();
    try{await setup.act(JSON.stringify({type:'weather.configure',enabled:false,preset:'auto'}));}finally{await setup.dispose();}
    fibers.push(await ctx.plugin(plugin,{dataDir}));
    const invoke=(method,args={})=>ctx.typertGateway.invoke({namespace:'whaleHaven',method,args});
    const before=JSON.parse(await invoke('getState'));const view=JSON.parse(await invoke('sendChat',{text:'虚构安装验收：台灯亮着。',mode:'local'}));
    if(!view.scene || view.scene.room.version!==2 || !view.usage || !view.environment) throw new Error('Installed scene/usage/status contract missing.');
    const sceneBefore=view.scene.room.revision;
    await invoke('act',{actionJson:JSON.stringify({type:'scene.edit'})});
    const edited=JSON.parse(await invoke('act',{actionJson:JSON.stringify({type:'scene.rotate',id:view.scene.room.furniture.find(f=>f.kind==='desk').id,rotation:90})}));
    if(!edited.scene.editing || !edited.scene.canUndo)throw new Error('Installed edit contract failed.');
    const cancelled=JSON.parse(await invoke('act',{actionJson:JSON.stringify({type:'scene.cancel'})}));
    if(cancelled.scene.editing || cancelled.scene.room.revision!==sceneBefore)throw new Error('Installed cancel did not restore scene.');
    const act=action=>invoke('act',{actionJson:JSON.stringify(action)}).then(JSON.parse);
    await act({type:'focus.note',note:'虚构验收：回来继续检查属性撤销。'});
    const focused=await act({type:'focus.start',minutes:15});
    if(!focused.focus?.quiet || focused.focus.session?.status!=='running')throw new Error('Installed focus start contract failed.');
    const paused=await act({type:'focus.pause'});
    if(paused.focus.quiet || paused.focus.session.status!=='paused')throw new Error('Installed focus pause contract failed.');
    await act({type:'focus.resume'});const finished=await act({type:'focus.finish'});
    if(finished.focus.session.status!=='completed' || !finished.focus.note.includes('虚构验收'))throw new Error('Installed focus completion/note contract failed.');
    const snow=await act({type:'weather.configure',enabled:false,preset:'snow'});
    if(snow.weather?.scenery?.basis!=='preview' || snow.weather.activePreset!=='snow')throw new Error('Installed scenery contract failed.');
    await act({type:'weather.configure',enabled:false,preset:'auto'});
    if(!view.room.svg.includes('<svg')||!view.chat.messages.some(m=>m.mode==='local-demo')||main.seq!==originalSeq)throw new Error('Installed room/local chat/session isolation failed.');
    const record={packageEntry,packageVersion:requireProfile('dsh-whale-haven/package.json').version,desktopSdk:requireDesktop.resolve('@deepseek-ai/cordis'),scene3dContract:true,editCancel:true,focusContract:true,weatherSceneryContract:true,usageContract:true,nativeRpc:ctx.typert.local.list().filter(i=>i.namespace==='whaleHaven').length,roomSvg:true,independentChat:true,proactiveModelDefaultOff:!before.greeting.modelEnabled,paidModelCalls:0,verifiedAt:new Date().toISOString()};
    await fibers.pop().dispose();record.serviceUnavailableAfterUnload=false;
    try{await invoke('getState');}catch(e){record.serviceUnavailableAfterUnload=e.code==='gateway/service-unavailable';}
    if(!record.serviceUnavailableAfterUnload)throw new Error('Installed service was not released.');
    await writeFile(join(home,'installed-verification.json'),JSON.stringify(record,null,2),{mode:0o600});console.log(JSON.stringify(record,null,2));
  }finally{for(const f of fibers.reverse())await f.dispose();release();}
}
async function status() {
  const manager = await profileManager();
  const source=JSON.parse(await readFile(join(project,'package.json'),'utf8'));
  const installed=await readFile(join(profileDir,'node_modules/dsh-whale-haven/lib/build-info.json'),'utf8').then(JSON.parse,()=>null);
  const lastInstall=await readFile(join(home,'install-record.json'),'utf8').then(JSON.parse,()=>null);
  console.log(JSON.stringify({ sourceVersion:source.version,installedBuild:installed,lastInstall,home,profile,userData,
    selected: manager.readDesktopProfileState(selection).active,
    profiles: manager.listDesktopProfiles(home).map(({ name, webCapable, problem }) => ({ name, webCapable, problem })) }, null, 2));
}
const [action = 'help', value, ...extra] = process.argv.slice(2);
try {
  if (action === 'help') console.log('Isolated local DSH Desktop verification:\n  node scripts/local-desktop.mjs init\n  node scripts/local-desktop.mjs install [plugin.tgz]\n  node scripts/local-desktop.mjs uninstall\n  node scripts/local-desktop.mjs verify [workspace]\n  node scripts/local-desktop.mjs launch [workspace]\n  node scripts/local-desktop.mjs status');
  else {
    await validateInstallation();
    if (action === 'init') await init();
    else if (action === 'install') await install(value, extra);
    else if (action === 'uninstall') await packageCommand(['remove', 'dsh-whale-haven']);
    else if (action === 'launch') await launch(value);
    else if (action === 'verify') await verify(value);
    else if (action === 'status') await status();
    else throw new Error(`Unknown action: ${action}`);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
