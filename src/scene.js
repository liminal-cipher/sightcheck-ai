import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getSeats, getObstacles, eyePosition, analyzeSightline, getTarget, targetQuaternion } from './model.js';

// Neutral grays follow the 3D placeholders in the Figma file; red (color/accent)
// marks only the selected seat, teal (color/seat-compared) the remembered seat
// while comparing (see seatColor). The obstacle picked in the operator's
// 02 배치 step gets a white (color/on-overlay) outline, as in Figma frame "02 배치".
const color = { seat: '#5c5c5e', selected: '#b0122c', compared: '#0e6b75', wood: '#55403a', dark: '#171820', rail: '#343b47', backdrop: '#2a2a2d', outline: '#ffffff' };
const OUTLINE_PX = 1.5;
const BOX_TILE = 5;

// The color of seat `id` in a view. While comparing, seat A (`selected`, the
// remembered seat) is teal and seat B (`comparison`, the booking page's
// current seat) red, as on the booking page's seat map. Without a comparison
// the selected seat is red.
export function seatColor(id, {selected, comparison}) {
  if (comparison != null) return id === comparison ? color.selected : id === selected ? color.compared : color.seat;
  return id === selected ? color.selected : color.seat;
}

// A convex polygon, counter-clockwise in its own (a, b) plane, extruded along
// c from 0 to `depth` and moved by `matrix`: flat-shaded triangles with a
// gray `shade` as vertex color. Side walls listed in `open` (edge i runs from
// point i to point i + 1) are left out: they face the floor and are never seen.
function prism(points, depth, matrix, shade, open = []) {
  const position = [];
  const add = (...vertices) => { for (const [a, b, c] of vertices) position.push(a, b, c); };
  for (let i = 1; i < points.length - 1; i++) {
    add([...points[0], depth], [...points[i], depth], [...points[i + 1], depth]);
    add([...points[0], 0], [...points[i + 1], 0], [...points[i], 0]);
  }
  points.forEach((p, i) => {
    if (open.includes(i)) return;
    const q = points[(i + 1) % points.length];
    add([...p, 0], [...q, 0], [...q, depth], [...p, 0], [...q, depth], [...p, depth]);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.applyMatrix4(matrix);
  geometry.computeVertexNormals();
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(position.length).fill(shade), 3));
  return geometry;
}

// One theatre seat in metres, facing -z (yaw 0) with its origin on the floor
// right under the eye point (model.js eyePosition): a reclined back with a
// chamfered top (top edge about 0.95 m), a cushion with a sloped front edge
// (0.45 m), and two side standards that end in slim armrests (0.64 m), 0.55 m
// wide overall. Display only: the sight-line math ignores seats. 56 triangles.
export function seatGeometry() {
  // Profiles drawn as (forward, up) are extruded sideways along +x.
  const sideways = (x, width) => new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)).setPosition(x - width / 2, 0, 0);
  const back = new THREE.Matrix4().makeTranslation(0, 0.4, 0.17).multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(13)));
  const parts = [
    // Back, seen from the front: 0.48 wide, 0.56 tall, chamfered top corners.
    prism([[-0.24, 0], [0.24, 0], [0.24, 0.49], [0.18, 0.56], [-0.18, 0.56], [-0.24, 0.49]], 0.07, back, 1, [0]),
    // Cushion side profile: slightly raised, sloped front edge.
    prism([[-0.18, 0.35], [0.2, 0.35], [0.26, 0.4], [0.25, 0.45], [0.19, 0.47], [-0.18, 0.455]], 0.45, sideways(0, 0.45), 1, [0]),
  ];
  // Side standards: narrow on the floor, an armrest on top; darker than the seat.
  // At 0.55 m seat spacing neighboring standards touch and read as one.
  for (const x of [-0.26, 0.26]) parts.push(prism([[-0.18, 0], [0.06, 0], [0.22, 0.64], [-0.22, 0.64]], 0.03, sideways(x, 0.03), 0.6, [0]));
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

// Frees everything a subtree holds on the GPU. InstancedMesh keeps its own
// instance buffers, which only its dispose() releases.
export function disposeTree(root) {
  const geometries = new Set(), materials = new Set(), textures = new Set(), instanced = new Set();
  root.traverse(object => {
    if (object.isInstancedMesh) instanced.add(object);
    if (object.geometry) geometries.add(object.geometry);
    for (const mat of Array.isArray(object.material) ? object.material : object.material ? [object.material] : []) {
      materials.add(mat); if (mat.map) textures.add(mat.map);
    }
  });
  instanced.forEach(x => x.dispose()); geometries.forEach(x => x.dispose()); materials.forEach(x => x.dispose()); textures.forEach(x => x.dispose());
}

export class VenueViewer {
  constructor(container, onStatus) {
    this.container = container;
    this.onStatus = onStatus;
    this.view = { selected: 12, comparison: null, layout: 'theatre', mode: 'seat', eyeHeight: 1.2, overlay: false };
    this.yaw = 0; this.pitch = 0; this.renderCount = 0;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(color.backdrop);
    this.scene.fog = new THREE.Fog(color.backdrop, 22, 44);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.05, 60);
    this.cameraB = this.camera.clone();
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.25;
      this.canvas = this.renderer.domElement;
      this.canvas.tabIndex = 0;
      this.canvas.setAttribute('role', 'img');
      this.canvas.setAttribute('aria-label', '선택 좌석의 3D 시야. 드래그하거나 방향키로 둘러보세요.');
      container.append(this.canvas);
      this.canvas.addEventListener('webglcontextlost', event => {event.preventDefault(); if (!this.destroyed) onStatus('그래픽 연결이 끊겼습니다. 페이지를 새로고침하세요.');});
      this.canvas.addEventListener('webglcontextrestored', () => this.schedule());
      this.bindInteraction();
      this.resizeObserver = new ResizeObserver(() => this.schedule());
      this.resizeObserver.observe(container);
    } catch (error) {
      this.unavailable = true;
      const fallback = document.createElement('div');
      fallback.className = 'webgl-fallback';
      fallback.textContent = '이 브라우저에서는 3D를 실행할 수 없습니다. 좌석도와 가림 계산은 계속 이용할 수 있습니다. 정적 시야 이미지는 아직 준비되지 않았습니다.';
      container.append(fallback);
      onStatus('3D 실행 불가 · 좌석도 사용 가능');
    }
  }

  bindInteraction() {
    let start;
    this.canvas.addEventListener('pointerdown', event => {
      if (this.view.mode !== 'seat') return;
      this.canvas.setPointerCapture(event.pointerId);
      start = {x: event.clientX, y: event.clientY, yaw: this.yaw, pitch: this.pitch};
    });
    this.canvas.addEventListener('pointermove', event => {
      if (!start) return;
      this.yaw = Math.max(-0.8, Math.min(0.8, start.yaw - (event.clientX - start.x) * 0.004));
      this.pitch = Math.max(-0.35, Math.min(0.35, start.pitch + (event.clientY - start.y) * 0.003));
      this.schedule();
    });
    this.canvas.addEventListener('pointerup', () => {start = null;});
    this.canvas.addEventListener('pointercancel', () => {start = null;});
    this.canvas.addEventListener('keydown', event => {
      const actions = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] };
      if (actions[event.key] && this.view.mode === 'seat') {
        event.preventDefault();
        this.yaw = THREE.MathUtils.clamp(this.yaw + actions[event.key][0], -0.8, 0.8);
        this.pitch = THREE.MathUtils.clamp(this.pitch + actions[event.key][1], -0.35, 0.35);
        this.schedule();
      }
    });
  }

  material(hex, options = {}) { return new THREE.MeshStandardMaterial({color: hex, roughness: 0.8, metalness: 0.05, ...options}); }
  box(parent, size, position, material) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.set(...position); parent.add(mesh); return mesh;
  }
  // Many boxes with one material, drawn as InstancedMeshes of one unit box,
  // each instance scaled to `size` and moved to `position`. One mesh per
  // BOX_TILE × BOX_TILE m floor tile keeps frustum culling useful: a seat
  // camera skips the tiles behind it. Returns the group holding the tiles.
  boxes(parent, items, material, name) {
    const group = new THREE.Group(); group.name = name; parent.add(group);
    const tiles = new Map();
    for (const item of items) {
      const key = `${Math.floor(item[1][0] / BOX_TILE)},${Math.floor(item[1][2] / BOX_TILE)}`;
      if (!tiles.has(key)) tiles.set(key, []);
      tiles.get(key).push(item);
    }
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
    for (const tile of tiles.values()) {
      const mesh = new THREE.InstancedMesh(geometry, material, tile.length);
      tile.forEach(([size, at], i) => mesh.setMatrixAt(i, matrix.compose(position.set(...at), rotation, scale.set(...size))));
      mesh.computeBoundingSphere(); group.add(mesh);
    }
    return group;
  }
  cylinder(parent, radius, height, position, material, segments = 20) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, segments), material);
    mesh.position.set(...position); parent.add(mesh); return mesh;
  }

  rebuild(model, layout) {
    this.model = model; this.view.layout = layout; this.seats = getSeats(model);
    if (this.unavailable) return;
    if (this.root) { this.scene.remove(this.root); disposeTree(this.root); }
    this.outline = null; this.obstacleMeshes = new Map();
    const root = this.root = new THREE.Group(); this.scene.add(root);
    if (model.schemaVersion===3) {this.rebuildVenue(root,model,layout);this.updateHighlight();return;}
    root.add(new THREE.HemisphereLight('#f5eee3', '#303347', 2.2));
    const frontLight = new THREE.DirectionalLight('#ffdfbe', 3.5); frontLight.position.set(-5, 7, 4); root.add(frontLight);
    const stageLight = new THREE.PointLight('#d1efa3', 65, 14, 2); stageLight.position.set(0, 4.8, 0.6); root.add(stageLight);
    const rim = new THREE.PointLight('#8c9fe8', 35, 18, 2); rim.position.set(5, 6, -3); root.add(rim);
    const floor = this.material('#24262e'), wood = this.material(color.wood), wall = this.material('#28242a');
    const glow = this.material('#e0fdb8', { emissive: '#bbec80', emissiveIntensity: 1.5 });
    const metal = this.material('#555a63', {roughness: 0.35, metalness: 0.5});
    const venueWidth = Math.max(model.stageWidth + 2.2, ...this.seats.map(s => Math.abs(s.x) * 2 + 2));
    const railZ = getObstacles(model, layout).find(o => o.id === 'rail')?.position[2] ?? Math.min(...this.seats.map(s => s.z));
    const endZ = Math.max(...this.seats.map(s => s.z)) + 1.2;
    const stageHeight = model.stageHeight ?? 0.6;
    const floorHeight = Math.max(8.5, ...this.seats.map(s => s.floor + 3));
    this.camera.far = this.cameraB.far = Math.max(60, endZ * 3);
    this.scene.fog = new THREE.Fog(color.backdrop, Math.max(22,endZ+5), Math.max(44,endZ*3));
    this.box(root, [venueWidth, 0.24, endZ + 6], [0, -0.13, (endZ - 6) / 2], floor);
    if (model.schemaVersion === 2) {
      // Row platforms are a stylized visual envelope, not unmeasured architectural reconstruction.
      this.boxes(root, this.seats.map(seat => [[0.85, Math.max(0.08,seat.floor), 1.1], [seat.x,seat.floor/2-0.04,seat.z]]), floor, 'platforms');
    } else {
    this.box(root, [venueWidth, model.balconyHeight, endZ - railZ + 0.7], [0, model.balconyHeight / 2 - 0.05, (railZ + endZ) / 2], floor);
    for (const row of [1, 3]) {
      const seat = this.seats[row * 5];
      this.box(root, [venueWidth - 1, row === 1 ? 0.24 : model.rowRise, 1.3], [0, seat.floor - (row === 1 ? 0.12 : model.rowRise / 2), seat.z + 0.13], floor);
      this.box(root, [venueWidth - 1.1, 0.023, 0.025], [0, seat.floor + 0.008, seat.z - 0.5], glow);
    }
    }
    this.box(root, [0.25, floorHeight, endZ + 6], [-venueWidth / 2, floorHeight/2-0.1, (endZ - 6) / 2], wall);
    this.box(root, [0.25, floorHeight, endZ + 6], [venueWidth / 2, floorHeight/2-0.1, (endZ - 6) / 2], wall);
    this.box(root, [venueWidth, floorHeight, 0.2], [0, floorHeight/2-0.1, -model.stageDepth-1.8], this.material('#11141c'));
    for (const side of [-1, 1]) {
      for (let z = -4; z < endZ; z += 0.6) this.box(root, [0.08, 7.2, 0.16], [side * (venueWidth / 2 - 0.16), 3.6, z], wood);
      this.box(root, [0.08, 0.07, endZ + 4], [side * (venueWidth / 2 - 0.25), 5.5, (endZ - 4) / 2], glow);
      for (let i = 0; i < 5; i++) this.box(root, [0.15, 6, 0.26], [side * (model.stageWidth / 2 + 0.65), 3, -1 - i * 0.75], this.material('#654750'));
    }
    const stage = new THREE.Group(); stage.position.x = model.stageOffset; root.add(stage);
    this.box(stage, [model.stageWidth + 0.8, Math.max(0.03,stageHeight), model.stageDepth], [0, stageHeight/2, -model.stageDepth / 2 + 0.4], wood);
    this.box(stage, [model.stageWidth + 0.7, 0.03, 0.04], [0, stageHeight+0.01, 0.39], glow);
    this.box(stage, [model.stageWidth - 0.4, 0.03, model.stageDepth - 0.3], [0, stageHeight+0.01, -model.stageDepth / 2 + 0.3], this.material('#4f5353'));

    // A modest reusable scenic asset, authored as geometry rather than AI-generated seat images.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.065, 10, 64), glow);
    ring.position.set(0, 2.35, -Math.min(model.stageDepth - 0.3, 2.7)); stage.add(ring);
    this.box(stage, [model.stageWidth - 1.1, 3.8, 0.18], [0, 2.6, -model.stageDepth + 0.5], this.material('#25382e'));
    // Put the ring just in front of the backdrop for every stage depth.
    ring.position.z = -model.stageDepth + 0.66;
    const labelCanvas = document.createElement('canvas'); labelCanvas.width = 1024; labelCanvas.height = 256;
    const context = labelCanvas.getContext('2d');
    context.fillStyle = '#25382e'; context.fillRect(0, 0, 1024, 256);
    context.textAlign = 'center'; context.fillStyle = '#e0ecd8'; context.font = '500 64px Georgia';
    context.fillText(layout === 'theatre' ? 'THE OTHER SIDE' : 'AFTER HOURS', 512, 100);
    context.fillStyle = '#9cae9c'; context.font = '24px Arial'; context.fillText('OREUM  ·  LIVE SESSION', 512, 158);
    const texture = new THREE.CanvasTexture(labelCanvas); texture.colorSpace = THREE.SRGBColorSpace;
    const title = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.15), new THREE.MeshBasicMaterial({map: texture}));
    title.position.set(0, 4, -model.stageDepth + 0.61); stage.add(title);
    this.mannequin(stage, [-1.3, stageHeight+0.02, -1], this.material('#d2c0a7'));
    this.mannequin(stage, [1.2, stageHeight+0.02, -1.45], this.material('#9ca5b4'));
    for (const obstacle of getObstacles(model, layout)) {
      this.obstacleMeshes.set(obstacle.id, this.box(root, obstacle.size, obstacle.position, this.material(obstacle.id === 'rail' ? color.rail : '#363d45', {metalness: 0.35, roughness: 0.4})));
      if (obstacle.id === 'tower') {
        this.box(root, [0.95, 0.15, 0.85], [obstacle.position[0], 3.2, obstacle.position[2]], metal);
      }
    }
    this.createSeats(root);
    this.overlay = new THREE.Group(); root.add(this.overlay);
    this.updateHighlight();
    this.schedule();
  }

  rebuildVenue(root,model,layout) {
    const all=[...this.seats.map(s=>[s.x,s.floor,s.z]),...model.targets.map(t=>t.position)],xs=all.map(p=>p[0]),zs=all.map(p=>p[2]);
    const minX=Math.min(...xs)-7,maxX=Math.max(...xs)+7,minZ=Math.min(...zs)-8,maxZ=Math.max(...zs)+7;
    const span=Math.max(maxX-minX,maxZ-minZ,18),maxY=Math.max(...this.seats.map(s=>s.floor+3),...model.targets.map(t=>t.position[1]+t.size[1]/2),8);
    this.camera.far=this.cameraB.far=span*5;this.scene.fog=new THREE.Fog(color.backdrop,span*1.5,span*4);
    root.add(new THREE.HemisphereLight('#ffffff','#3a3a3a',2.2));
    const light=new THREE.DirectionalLight('#ffffff',2.6);light.position.set(-span/3,maxY+8,span/3);root.add(light);
    this.box(root,[maxX-minX,.2,maxZ-minZ],[(minX+maxX)/2,-.15,(minZ+maxZ)/2],this.material('#3d3c3d'));
    if(model.venueType!=='stadium') {
      const wall=this.material('#262628');
      this.box(root,[.2,maxY,maxZ-minZ],[minX,maxY/2,(minZ+maxZ)/2],wall);
      this.box(root,[.2,maxY,maxZ-minZ],[maxX,maxY/2,(minZ+maxZ)/2],wall);
      this.box(root,[maxX-minX,maxY,.2],[(minX+maxX)/2,maxY/2,minZ],wall);
    }
    // These platforms are a visual envelope; only registered obstacles decide occlusion.
    const platforms=this.seats.filter(s=>s.floor>0).map(s=>[[1,Math.max(.08,s.floor),1.25],[s.x,s.floor/2-.04,s.z]]);
    if(platforms.length)this.boxes(root,platforms,this.material('#333335'),'platforms');
    // Targets are plain flat planes (no painted text): the widget names what
    // blocks the view in HTML, which stays sharp at any size.
    for(const t of model.targets) {
      const horizontal=Math.abs(t.rotation[0])>45;
      const fill=horizontal?'#6e6e6e':model.venueType==='cinema'?'#d4d4d4':'#8c8c8c';
      const plane=new THREE.Mesh(new THREE.PlaneGeometry(...t.size),new THREE.MeshBasicMaterial({color:fill,side:THREE.DoubleSide,toneMapped:false}));
      plane.position.set(...t.position);plane.quaternion.copy(targetQuaternion(t));root.add(plane);
    }
    for(const obstacle of getObstacles(model,layout)) {
      const mesh=this.box(root,obstacle.size,obstacle.position,this.material('#141414',{roughness:.7}));mesh.quaternion.copy(targetQuaternion({rotation:obstacle.rotation || [0,0,0]}));
      this.obstacleMeshes.set(obstacle.id,mesh);
    }
    this.createSeats(root);this.overlay=new THREE.Group();root.add(this.overlay);this.schedule();
  }

  mannequin(parent, position, material) {
    const person = new THREE.Group(); person.position.set(...position); parent.add(person);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 8), material); head.position.y = 1.52; person.add(head);
    this.cylinder(person, 0.19, 0.55, [0, 1.12, 0], material);
    for (const side of [-1, 1]) {
      this.cylinder(person, 0.075, 0.65, [side * 0.1, 0.46, 0], material);
      const arm = this.cylinder(person, 0.055, 0.52, [side * 0.24, 1.06, 0], material); arm.rotation.z = side * 0.12;
    }
  }

  // All seats are one InstancedMesh of seatGeometry(); the instance color is
  // the seat's color (seatColor) and the white material lets it show as is.
  createSeats(root) {
    const mesh = this.seatMesh = new THREE.InstancedMesh(seatGeometry(), this.material('#ffffff', {vertexColors: true}), this.seats.length);
    mesh.name = 'seats';
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    for (const seat of this.seats) {
      rotation.setFromAxisAngle(up, THREE.MathUtils.degToRad(seat.yaw || 0));
      mesh.setMatrixAt(seat.id, matrix.compose(position.set(seat.x, seat.floor, seat.z), rotation, scale));
    }
    root.add(mesh); this.paintSeats();
  }
  paintSeats() {
    const mesh = this.seatMesh;
    if (!mesh) return;
    const colors = new Map();
    for (const seat of this.seats) {
      const hex = seatColor(seat.id, this.view);
      if (!colors.has(hex)) colors.set(hex, new THREE.Color(hex));
      mesh.setColorAt(seat.id, colors.get(hex));
    }
    mesh.instanceColor.needsUpdate = true;
  }

  setView(view) {
    const changed = view.selected !== this.view.selected || view.mode !== this.view.mode || view.comparison !== this.view.comparison || view.targetId !== this.view.targetId;
    const highlight = (view.highlightObstacle ?? this.view.highlightObstacle) !== this.view.highlightObstacle;
    this.view = {...this.view, ...view};
    if (changed) {this.yaw = 0; this.pitch = 0;}
    this.paintSeats();
    if (highlight) this.updateHighlight();
    this.updateOverlay(); this.schedule();
  }

  // Outlines the obstacle named by view.highlightObstacle (operator only; the
  // widget never sets it). Drawing only: the sight-line math reads the model.
  // WebGL draws plain lines 1 px wide at most, so the outline uses the
  // screen-space LineSegments2 / LineMaterial addon for a 1.5 px stroke.
  updateHighlight() {
    if (this.outline) {
      this.outline.parent?.remove(this.outline);
      this.outline.geometry.dispose(); this.outline.material.dispose(); this.outline = null;
    }
    const mesh = this.view.highlightObstacle ? this.obstacleMeshes?.get(this.view.highlightObstacle) : null;
    if (!mesh || this.unavailable) return;
    const edges = new THREE.EdgesGeometry(mesh.geometry);
    const geometry = new LineSegmentsGeometry().fromEdgesGeometry(edges); edges.dispose();
    // Drawn over everything so the picked obstacle stays findable behind seats.
    const material = new LineMaterial({color: color.outline, linewidth: OUTLINE_PX, worldUnits: false, depthTest: false, transparent: true, toneMapped: false});
    this.outline = new LineSegments2(geometry, material);
    this.outline.renderOrder = 20; this.outline.name = 'obstacle-outline';
    mesh.add(this.outline);
  }

  resetDirection() {this.yaw = 0; this.pitch = 0; this.schedule();}
  updateOverlay() {
    if (!this.overlay) return;
    for (const object of [...this.overlay.children]) { object.geometry.dispose(); object.material.dispose(); this.overlay.remove(object); }
    if (!this.view.overlay) return;
    const result = analyzeSightline(this.model, this.seats[this.view.selected], this.view.layout, this.view.eyeHeight,this.view.targetId);
    const positions = [];
    for (const sample of result.samples.filter(x => x.blocked)) positions.push(sample.x, sample.y, sample.z + 0.01);
    const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const points = new THREE.Points(geometry, new THREE.PointsMaterial({color:'#ffae79', size:0.1, depthTest:false, transparent:true, opacity:0.85}));
    points.renderOrder = 10; this.overlay.add(points);
  }
  positionCamera(camera, seat, aspect) {
    camera.aspect = aspect; camera.fov = 60;
    if (this.view.mode === 'overview') {
      const box=new THREE.Box3();for(const s of this.seats)box.expandByPoint(new THREE.Vector3(s.x,s.floor,s.z));
      const center=box.getCenter(new THREE.Vector3()),span=Math.max(...box.getSize(new THREE.Vector3()).toArray(),15);
      camera.position.copy(center).add(new THREE.Vector3(span,span,span*1.25));camera.lookAt(center);
    } else {
      camera.position.copy(eyePosition(seat, this.view.eyeHeight));
      const target = new THREE.Vector3(...getTarget(this.model,this.view.targetId).position);
      const direction = target.sub(camera.position).normalize();
      direction.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
      direction.y += this.pitch;
      camera.lookAt(camera.position.clone().add(direction));
    }
    camera.updateProjectionMatrix();
  }
  schedule() {
    if (this.unavailable || this.scheduled || this.destroyed) return;
    this.scheduled = true;
    requestAnimationFrame(() => {this.scheduled = false; this.render();});
  }
  render() {
    if (this.destroyed || !this.model || !this.container.clientWidth || !this.container.clientHeight) return;
    const started = performance.now();
    const width = Math.floor(this.container.clientWidth), height = Math.floor(this.container.clientHeight);
    // CSS size can already match while the GPU drawing buffer is still 300×150.
    if (this.renderWidth !== width || this.renderHeight !== height) {
      this.renderer.setSize(width, height); this.renderWidth = width; this.renderHeight = height;
    }
    const compare = this.view.comparison != null && this.view.mode !== 'overview';
    this.outline?.material.resolution.set(width, height);
    this.renderer.setScissorTest(compare);
    this.overlay.visible = this.view.overlay;
    if (compare) {
      const half = Math.floor(width / 2);
      this.positionCamera(this.camera, this.seats[this.view.selected], half / height);
      this.renderer.setViewport(0, 0, half, height); this.renderer.setScissor(0, 0, half, height);
      this.renderer.render(this.scene, this.camera);
      this.overlay.visible = false;
      this.positionCamera(this.cameraB, this.seats[this.view.comparison], (width - half) / height);
      this.renderer.setViewport(half, 0, width - half, height); this.renderer.setScissor(half, 0, width - half, height);
      this.renderer.render(this.scene, this.cameraB);
    } else {
      this.renderer.setViewport(0, 0, width, height);
      this.positionCamera(this.camera, this.seats[this.view.selected], width / height);
      this.renderer.render(this.scene, this.camera);
    }
    this.renderCount++;
    this.lastRenderMs = performance.now() - started;
    this.canvas.dataset.renderCount = String(this.renderCount);
    this.canvas.dataset.renderMs = this.lastRenderMs.toFixed(1);
    this.onStatus(`3D 준비됨 · 모델 v${this.model.version}`);
    this.onRender?.();
  }
  // Where a world point lands in the container (CSS px) after the last render,
  // so pages can place HTML labels over the canvas. side 'B' is the right half
  // in comparison view. Returns null for points behind the camera.
  project(position, side = 'A') {
    if (this.unavailable || !this.renderWidth) return null;
    const compare = this.view.comparison != null && this.view.mode !== 'overview';
    const half = Math.floor(this.renderWidth / 2);
    const left = compare && side === 'B' ? half : 0;
    const width = !compare ? this.renderWidth : side === 'B' ? this.renderWidth - half : half;
    const point = new THREE.Vector3(...position).project(side === 'B' ? this.cameraB : this.camera);
    if (point.z < -1 || point.z > 1) return null;
    return {x: left + (point.x + 1) / 2 * width, y: (1 - point.y) / 2 * this.renderHeight, left, width};
  }
  downloadImage() {
    if (this.unavailable) return;
    this.render();
    const source = this.canvas;
    const out = document.createElement('canvas'); out.width = source.width; out.height = source.height;
    const ctx = out.getContext('2d'); ctx.drawImage(source, 0, 0);
    ctx.fillStyle = 'rgba(14,18,26,0.88)'; ctx.fillRect(0, out.height - 70, out.width, 70);
    ctx.fillStyle = '#e5efdb'; ctx.font = `${Math.max(14, out.width / 55)}px sans-serif`;
    const seats = [this.seats[this.view.selected].label, this.view.comparison != null ? this.seats[this.view.comparison].label : null].filter(Boolean).join(' / ');
    ctx.fillText(`시야체크 · ${this.model.schemaVersion === 2 ? '도면 변환 · 현장 검수 전' : '가상 모델 추정'} | 좌석 ${seats} | 눈높이 ${this.view.eyeHeight.toFixed(2)}m | v${this.model.version}`, 20, out.height - 37);
    ctx.fillText('실제 좌석 시야·예매 가능 여부를 보증하지 않습니다.', 20, out.height - 14);
    // Keep the export within the user's click and avoid expiring a blob URL mid-download.
    const link = document.createElement('a');
    link.href = out.toDataURL('image/png'); link.download = `sightcheck-${seats.replace(/\W/g, '-')}.png`;
    document.body.append(link); link.click(); link.remove();
  }
  // Releases the GPU objects and the WebGL context itself (browsers cap live
  // contexts per page); a later `new VenueViewer` makes a fresh canvas.
  destroy() {
    if (this.destroyed) return;
    this.destroyed=true;this.resizeObserver?.disconnect();
    disposeTree(this.scene); this.outline = null;
    this.renderer?.dispose();this.renderer?.forceContextLoss();this.canvas?.remove();
  }
}
