import test from 'node:test';
import assert from 'node:assert/strict';
import * as Three from 'three';
import { clientModule } from './client-loader.mjs';

const { WeatherBackdrop, SceneLifetime, weatherWindowFocus } = await clientModule('export { WeatherBackdrop, weatherWindowFocus } from "./src/client/scene/WeatherBackdrop.ts"; export { SceneLifetime } from "./src/client/scene/SceneLifecycle.ts";');
function setup(options) {
  const scene = new Three.Scene(), scope = new SceneLifetime();
  return { scene, scope, view: new WeatherBackdrop(Three, scene, scope, options) };
}
const item = (window, name) => window.getObjectByName('weather-' + name);
function particleData(scene) {
  return scene.children.flatMap(window => [
    Array.from(item(window, 'rain').geometry.getAttribute('position').array),
    Array.from(item(window, 'snow').instanceMatrix.array),
  ]);
}
function uploadVersions(scene) {
  return scene.children.flatMap(window => [
    item(window, 'rain').geometry.getAttribute('position').version,
    item(window, 'snow').instanceMatrix.version,
    item(window, 'clouds').instanceMatrix.version,
    item(window, 'sky').geometry.getAttribute('color').version,
  ]);
}
function bounds(mesh, instance) {
  const matrix = new Three.Matrix4(), point = new Three.Vector3();
  if (instance !== undefined) mesh.getMatrixAt(instance, matrix);
  const positions = mesh.geometry.getAttribute('position'), box = new Three.Box3();
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index);
    if (instance !== undefined) point.applyMatrix4(matrix);
    point.add(mesh.position); box.expandByPoint(point);
  }
  return box;
}
function assertInsidePane(window) {
  const { width, height } = item(window, 'sky').geometry.parameters;
  for (const name of ['rain', 'snow', 'clouds', 'sun', 'sun-halo', 'sun-rays', 'lightning', 'snow-cap']) {
    const mesh = item(window, name);
    if (!mesh.visible) continue;
    for (let instance = 0; instance < (mesh.isInstancedMesh ? mesh.count : 1); instance++) {
      const box = bounds(mesh, mesh.isInstancedMesh ? instance : undefined);
      assert.ok(box.min.x >= -width / 2 - 1e-6 && box.max.x <= width / 2 + 1e-6, name + ' horizontal bounds');
      assert.ok(box.min.y >= -height / 2 - 1e-6 && box.max.y <= height / 2 + 1e-6, name + ' vertical bounds');
      assert.ok(box.min.z >= 0 && box.max.z <= 0.03, name + ' remains on the window insert');
    }
  }
}
function settle(view, preset, lighting = 'day') {
  view.update(preset, lighting);
  for (let step = 0; step < 120; step++) view.frame(step * 100, 0.1);
}

test('all painted weather stays inside each existing window through transitions and long sessions', t => {
  const { scene, scope, view } = setup(); t.after(() => scope.dispose());
  assert.equal(scene.children.length, 2);
  assert.deepEqual({ x: scene.children[0].position.x, y: scene.children[0].position.y, z: scene.children[0].position.z }, { ...weatherWindowFocus });
  for (const preset of ['rain', 'snow', 'thunder', 'clear', 'snow', 'cloudy']) {
    view.update(preset, 'day');
    for (let step = 0; step < 500; step++) {
      view.frame(step * 100, 0.1);
      if (step % 37 === 0 || step === 499) for (const window of scene.children) assertInsidePane(window);
    }
  }
  const lights = []; scene.traverse(object => { if (object.isLight) lights.push(object); });
  assert.equal(lights.length, 0, 'weather cannot illuminate the room or the character');
});

test('sunny weather has a whole visible sun and the drifting clouds never cover its disc', t => {
  const { scene, scope, view } = setup(); t.after(() => scope.dispose());
  settle(view, 'clear');
  for (let step = 0; step < 800; step++) {
    view.frame(step * 100, 0.1);
    if (step % 43) continue;
    for (const window of scene.children) {
      const sun = item(window, 'sun'), clouds = item(window, 'clouds'), sunBox = bounds(sun);
      assert.ok(sun.material.opacity > 0.99);
      assert.ok(item(window, 'sun-halo').material.opacity > 0.15);
      assert.ok(item(window, 'sun-rays').material.opacity > 0.5);
      for (let index = 0; index < clouds.count; index++) {
        const cloudBox = bounds(clouds, index);
        if (cloudBox.getSize(new Three.Vector3()).length() < 1e-6) continue;
        assert.ok(cloudBox.max.x < sunBox.min.x || cloudBox.min.x > sunBox.max.x || cloudBox.max.y < sunBox.min.y || cloudBox.min.y > sunBox.max.y, 'a cloud must not hide the sunny-weather sun');
      }
    }
  }
});

test('rain uses visible filled drops and snow has circular flakes plus a painted hill snow cap', t => {
  const { scene, scope, view } = setup(); t.after(() => scope.dispose());
  settle(view, 'rain');
  for (const window of scene.children) {
    const rain = item(window, 'rain'), positions = rain.geometry.getAttribute('position');
    assert.ok(rain.visible && rain.isMesh && rain.material.opacity > 0.75);
    assert.ok(positions.getX(1) - positions.getX(0) > 0.01, 'a drop has real width on platforms that restrict line width');
    assert.ok(item(window, 'sun').material.opacity < 0.01);
    assert.ok(item(window, 'snow-cap').material.opacity < 0.01);
  }
  settle(view, 'snow');
  for (const window of scene.children) {
    const snow = item(window, 'snow');
    assert.ok(snow.visible && snow.isInstancedMesh);
    assert.equal(snow.geometry.type, 'CircleGeometry');
    assert.ok(snow.material.opacity > 0.99);
    assert.ok(item(window, 'snow-cap').material.opacity > 0.9);
    assert.equal(item(window, 'rain').visible, false);
    assertInsidePane(window);
  }
  settle(view, 'clear');
  for (const window of scene.children) assert.ok(item(window, 'snow-cap').material.opacity < 0.01, 'snow cap clears with the weather');
});

test('reduced-motion weather freezes precipitation, clouds and soft lightning without repeated GPU uploads', t => {
  const { scene, scope, view } = setup({ reducedMotion: true }); t.after(() => scope.dispose());
  for (const preset of ['thunder', 'snow']) {
    view.update(preset, 'evening'); view.frame(0, 0.1);
    const before = particleData(scene), versions = uploadVersions(scene), bolts = scene.children.map(window => item(window, 'lightning').material.opacity);
    for (let step = 0; step < 1000; step++) view.frame(step * 100, 0.1);
    assert.deepEqual(particleData(scene), before);
    assert.deepEqual(uploadVersions(scene), versions);
    assert.deepEqual(scene.children.map(window => item(window, 'lightning').material.opacity), bolts);
    for (const window of scene.children) assertInsidePane(window);
  }
});

test('changing reduced motion while mounted stops and resumes the same weather objects', t => {
  const { scene, scope, view } = setup(); t.after(() => scope.dispose());
  settle(view, 'thunder');
  const moving = particleData(scene); view.frame(12100, 0.1); assert.notDeepEqual(particleData(scene), moving);
  view.setReducedMotion(true);
  const still = particleData(scene), versions = uploadVersions(scene);
  for (let step = 0; step < 180; step++) view.frame(12200 + step * 100, 0.1);
  assert.deepEqual(particleData(scene), still); assert.deepEqual(uploadVersions(scene), versions);
  view.setReducedMotion(false); view.frame(31000, 0.1); assert.notDeepEqual(particleData(scene), still);
});

test('weather limits geometry uploads, with a lower update rate and particle count on low quality', t => {
  const normal = setup(), low = setup({ quality: 'low' }); t.after(() => { normal.scope.dispose(); low.scope.dispose(); });
  assert.ok(item(low.scene.children[0], 'snow').count < item(normal.scene.children[0], 'snow').count);
  assert.ok(low.scene.children[0].children.length < normal.scene.children[0].children.length);
  for (const fixture of [normal, low]) {
    fixture.view.update('rain', 'day'); fixture.view.frame(0, 0.1);
    const attribute = item(fixture.scene.children[0], 'rain').geometry.getAttribute('position'), before = attribute.version;
    for (let step = 0; step < 60; step++) fixture.view.frame(step * 1000 / 60, 1 / 60);
    const updates = attribute.version - before;
    assert.ok(updates > 0 && updates <= (fixture === low ? 13 : 25), 'weather uploads need not follow every room frame');
  }
});

test('weather transitions reuse resources and closing releases every geometry, material and instance buffer once', () => {
  const { scene, scope, view } = setup(), resources = new Set(); let disposed = 0;
  const collect = target => { scene.traverse(object => {
    if (object.isInstancedMesh) target.add(object);
    if (object.geometry) target.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : object.material ? [object.material] : []) target.add(material);
  }); };
  collect(resources);
  for (const resource of resources) resource.addEventListener('dispose', () => disposed++);
  const identities = [...resources];
  for (const preset of ['snow', 'clear', 'thunder', 'cloudy', 'rain']) settle(view, preset);
  const after = new Set(); collect(after); assert.deepEqual([...after], identities);
  scope.dispose(); view.dispose(); scope.dispose(); view.update('snow', 'day'); view.frame(90000, 0.1);
  assert.equal(disposed, resources.size); assert.equal(scene.children.length, 0);
});
