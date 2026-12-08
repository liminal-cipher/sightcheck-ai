import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {VenueViewer, disposeTree} from '../src/scene.js';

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
