import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {disposeTree} from '../src/scene.js';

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
