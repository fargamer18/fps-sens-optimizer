// Three.js presentation. Reads the camera angle and drill targets; never changes them.

import * as THREE from 'three';
import type { AimState } from '../camera/aim';
import { DEG } from '../core/math';
import type { RenderTarget } from '../drills/types';
import { vFovDeg, viewportFor, type GameProfile } from '../profile/valorant';

function gridTexture(base: string, line: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = base; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = line; g.lineWidth = 2;
  g.strokeRect(1, 1, 254, 254);
  g.globalAlpha = 0.35; g.lineWidth = 1;
  g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 256); g.moveTo(0, 128); g.lineTo(256, 128); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const COLORS = { active: 0xff3344, anchor: 0xeeeeee, inactive: 0x4a5060 } as const;

export class Scene3D {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 500);
  private pool: THREE.Mesh[] = [];
  private geo = new THREE.SphereGeometry(1, 32, 20);
  private mats = {
    active: new THREE.MeshLambertMaterial({ color: COLORS.active, emissive: 0x330008 }),
    anchor: new THREE.MeshLambertMaterial({ color: COLORS.anchor, emissive: 0x222222 }),
    inactive: new THREE.MeshLambertMaterial({ color: COLORS.inactive }),
  };
  private marker: THREE.Mesh;
  viewport = { x: 0, y: 0, w: 1, h: 1 };

  constructor(host: HTMLElement, private profile: GameProfile) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.domElement.className = 'gl';
    host.appendChild(this.renderer.domElement);
    this.camera.rotation.order = 'YXZ';
    this.scene.background = new THREE.Color(0x0d0f14);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(3, 8, 2); this.scene.add(sun);

    // A room with a 1 m grid, so turning and strafing are easy to see.
    const W = 60, H = 24, floorY = -1.6;
    const mk = (w: number, h: number, base: string, line: string) => {
      const t = gridTexture(base, line); t.repeat.set(w / 2, h / 2);
      return new THREE.MeshBasicMaterial({ map: t });
    };
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, W), mk(W, W, '#1b1f27', '#2c3340'));
    floor.rotation.x = -Math.PI / 2; floor.position.y = floorY; this.scene.add(floor);
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, W), mk(W, W, '#12141a', '#1c2029'));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = floorY + H; this.scene.add(ceil);
    const walls: [number, number, number, string][] = [[0, 0, -W / 2, '#1d2230'], [Math.PI, 0, W / 2, '#231d26'], [Math.PI / 2, -W / 2, 0, '#1c2620'], [-Math.PI / 2, W / 2, 0, '#26231c']];
    for (const [ry, x, z, c] of walls) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mk(W, H, c, '#3a4252'));
      m.position.set(x, floorY + H / 2, z); m.rotation.y = ry; this.scene.add(m);
    }
    // Pillars for parallax in the strafe drill.
    const pm = new THREE.MeshLambertMaterial({ color: 0x2a303c });
    for (const [x, z] of [[-9, -16], [9, -16], [-16, 0], [16, 0], [-9, 16], [9, 16], [0, -22], [0, 22]]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.8, H, 0.8), pm);
      p.position.set(x, floorY + H / 2, z); this.scene.add(p);
    }
    // Calibration marker: a tall thin post straight ahead at yaw 0.
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.12, 6, 0.12), new THREE.MeshBasicMaterial({ color: 0x35e0c0 }));
    this.marker.position.set(0, 0, -10); this.marker.visible = false; this.scene.add(this.marker);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize(): void {
    const v = viewportFor(this.profile, window.innerWidth, window.innerHeight);
    this.viewport = v;
    this.renderer.setSize(v.w, v.h);
    const s = this.renderer.domElement.style;
    s.left = `${v.x}px`; s.top = `${v.y}px`;
    this.camera.aspect = v.w / v.h;
    this.camera.fov = vFovDeg(this.profile, this.camera.aspect);
    this.camera.updateProjectionMatrix();
  }

  showMarker(on: boolean): void { this.marker.visible = on; }

  render(aim: AimState, targets: RenderTarget[]): void {
    this.camera.position.set(aim.position.x, aim.position.y, aim.position.z);
    this.camera.rotation.y = -aim.yaw * DEG;
    this.camera.rotation.x = aim.pitch * DEG;
    while (this.pool.length < targets.length) {
      const m = new THREE.Mesh(this.geo, this.mats.active);
      this.pool.push(m); this.scene.add(m);
    }
    this.pool.forEach((m, i) => {
      const t = targets[i];
      m.visible = !!t;
      if (!t) return;
      m.position.set(t.pos.x, t.pos.y, t.pos.z);
      m.scale.setScalar(t.radiusM);
      m.material = this.mats[t.style];
    });
    this.renderer.render(this.scene, this.camera);
  }
}
