import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {VenueViewer, disposeTree, seatGeometry, seatColor} from '../src/scene.js';
import {toVenueModel, DEFAULT_MODEL} from '../src/model.js';

const disposed = target => { const flag = {value: false}; target.addEventListener('dispose', () => { flag.value = true; }); return flag; };

test('disposeTree frees instanced meshes, geometries and materials', () => {
  const root = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1), material = new THREE.MeshBasicMaterial();
  const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 4);
  root.add(new THREE.Mesh(geometry, material), instanced);
  const flags = [disposed(instanced), disposed(instanced.geometry), disposed(geometry), disposed(material)];
  disposeTree(root);
  assert.deepEqual(flags.map(f => f.value), [true, true, true, true]);
});

// A viewer without WebGL: only the obstacle meshes that updateHighlight reads.
function fakeViewer(ids) {
  const viewer = Object.create(VenueViewer.prototype);
  viewer.view = {highlightObstacle: ''};
  viewer.obstacleMeshes = new Map(ids.map(id => [id, new THREE.Mesh(new THREE.BoxGeometry(2, 1, .1), new THREE.MeshBasicMaterial())]));
  return viewer;
}
const outlines = mesh => mesh.children.filter(child => child.name === 'obstacle-outline');

test('only the highlighted obstacle carries a white outline, moved without a rebuild', () => {
  const viewer = fakeViewer(['rail', 'tower']);
  const rail = viewer.obstacleMeshes.get('rail'), tower = viewer.obstacleMeshes.get('tower');
  viewer.view.highlightObstacle = 'rail'; viewer.updateHighlight();
  assert.equal(outlines(rail).length, 1);
  assert.equal(outlines(tower).length, 0);
  const first = outlines(rail)[0], gone = disposed(first.geometry);
  assert.equal(first.material.color.getHexString(), 'ffffff');
  assert.equal(first.material.linewidth, 1.5);

  viewer.view.highlightObstacle = 'tower'; viewer.updateHighlight();
  assert.equal(outlines(rail).length, 0);
  assert.equal(outlines(tower).length, 1);
  assert.equal(gone.value, true);

  viewer.view.highlightObstacle = ''; viewer.updateHighlight();
  assert.equal(outlines(tower).length, 0);
});

test('an unknown obstacle id highlights nothing', () => {
  const viewer = fakeViewer(['rail']);
  viewer.view.highlightObstacle = 'deleted'; viewer.updateHighlight();
  assert.equal(outlines(viewer.obstacleMeshes.get('rail')).length, 0);
});

test('a seat is one small flat-shaded geometry of real seat size', () => {
  const geometry = seatGeometry();
  assert.equal(geometry.index, null);
  assert.deepEqual(Object.keys(geometry.attributes).sort(), ['color', 'normal', 'position']);
  const {position, normal} = geometry.attributes;
  assert.equal(position.count / 3, 56, 'triangles per seat');
  const {min, max} = geometry.boundingBox;
  assert.ok(max.x - min.x <= 0.56 && max.x - min.x >= 0.5, `width ${max.x - min.x}`);
  assert.equal(min.y, 0);
  assert.ok(max.y > 0.93 && max.y < 1, `back top ${max.y}`);
  assert.ok(min.z > -0.3 && max.z < 0.4, `depth ${min.z}..${max.z}`);
  // Above the armrests only the back remains, behind the eye point (x 0, z 0).
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) > 0.65) assert.ok(position.getZ(i) > 0.15, `vertex ${i} above the armrests sits in front of the back`);
    assert.ok(Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) < 1e-5);
  }
  geometry.dispose();
});

// rebuild() without WebGL: the scene graph only, no renderer.
function sceneViewer() {
  const viewer = Object.create(VenueViewer.prototype);
  Object.assign(viewer, {view: {selected: 2, comparison: null, mode: 'seat'}, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), cameraB: new THREE.PerspectiveCamera(), schedule() {}});
  return viewer;
}

test('all seats are one instanced mesh, freed by the next rebuild', () => {
  const viewer = sceneViewer(), model = toVenueModel(DEFAULT_MODEL);
  viewer.rebuild(model, 'theatre');
  const seats = viewer.root.children.filter(child => child.isInstancedMesh && child.name === 'seats');
  assert.equal(seats.length, 1);
  assert.equal(seats[0], viewer.seatMesh);
  assert.equal(seats[0].count, model.seats.length);
  const first = viewer.seatMesh, flags = [disposed(first), disposed(first.geometry), disposed(first.material)];
  viewer.rebuild(model, 'theatre');
  assert.deepEqual(flags.map(f => f.value), [true, true, true]);
  assert.notEqual(viewer.seatMesh, first);
});

test('a single seat is red; while comparing A is teal and B red, as on the booking map', () => {
  const red = '#b0122c', teal = '#0e6b75', gray = '#5c5c5e';
  assert.deepEqual([3, 4].map(id => seatColor(id, {selected: 3, comparison: null})), [red, gray]);
  assert.deepEqual([3, 4, 5].map(id => seatColor(id, {selected: 3, comparison: 4})), [teal, red, gray]);
  // The compare waiting state (A kept, no B yet) still shows a single seat.
  assert.equal(seatColor(3, {selected: 3, comparison: undefined}), red);

  const viewer = sceneViewer();
  viewer.rebuild(toVenueModel(DEFAULT_MODEL), 'theatre');
  const painted = (...ids) => ids.map(id => `#${viewer.seatMesh.getColorAt(id, new THREE.Color()).getHexString()}`);
  viewer.setView({selected: 2, comparison: null});
  assert.deepEqual(painted(2, 7), [red, gray]);
  viewer.setView({selected: 2, comparison: 7});
  assert.deepEqual(painted(2, 7, 9), [teal, red, gray]);
  viewer.setView({selected: 7, comparison: null});
  assert.deepEqual(painted(2, 7), [gray, red]);
});

test('raised seats stand on instanced platform tiles, freed by rebuild and destroy', () => {
  const venue = rows => ({...toVenueModel(DEFAULT_MODEL), seats: Array.from({length: rows * 10}, (_, i) => ({label: `S${i}`, row: Math.floor(i / 10), section: 'A', x: i % 10 * 0.55, z: 5 + Math.floor(i / 10) * 0.9, floor: Math.floor(i / 10) * 0.12, yaw: 0}))});
  const viewer = sceneViewer(), small = venue(2), large = venue(20);
  viewer.rebuild(large, 'theatre');
  const objects = viewer.root.children.length;
  const group = viewer.root.children.find(child => child.name === 'platforms');
  const tiles = group.children;
  // 5 m tiles: x 0..4.95 fits one tile, z 5.9..22.1 spans four; one box and one material shared.
  assert.equal(tiles.length, 4);
  assert.ok(tiles.every(tile => tile.isInstancedMesh && tile.geometry === tiles[0].geometry && tile.material === tiles[0].material));
  // Row 0 is on the floor and gets no platform, as before.
  assert.equal(tiles.reduce((sum, tile) => sum + tile.count, 0), 190);
  // The first raised seat (row 1: floor 0.12, x 0, z 5.9) keeps its 1 × 0.12 × 1.25 m box.
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3();
  tiles[0].getMatrixAt(0, matrix); matrix.decompose(position, new THREE.Quaternion(), scale);
  assert.deepEqual([...scale.toArray(), ...position.toArray()].map(v => +v.toFixed(6)), [1, 0.12, 1.25, 0, 0.02, 5.9]);
  const flags = [...tiles, tiles[0].geometry, tiles[0].material].map(disposed);

  // The object count no longer grows with the number of seats.
  viewer.rebuild(small, 'theatre');
  assert.equal(viewer.root.children.length, objects);
  assert.ok(flags.every(f => f.value));

  const last = viewer.root.children.find(child => child.name === 'platforms').children;
  const lastFlags = [...last, last[0].geometry, last[0].material].map(disposed);
  viewer.destroy();
  assert.ok(lastFlags.every(f => f.value));
});
