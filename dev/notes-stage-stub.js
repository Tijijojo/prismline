// Dev-only stand-in for src/render/stage.js (contract semantics: 12 sub-lanes, field centered at x=0,
// laneToX(f) = center x of sub-lane position f, judgment line at z=0, notes come from z=-LANE_LENGTH).
import * as THREE from 'three';
export const LANE_WIDTH = 0.5;
export const LANE_LENGTH = 32;
export const JUDGE_Z = 0;
export const laneToX = (f) => (f + 0.5 - 6) * LANE_WIDTH;

export class Stage {
  constructor(renderer, scene, camera) {
    this.camera = camera;
    camera.position.set(0, 2.4, 4.0);
    camera.lookAt(0, 0, -5);
    // sky
    const cv = document.createElement('canvas'); cv.width = 4; cv.height = 256;
    const g = cv.getContext('2d'); const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#05041a'); gr.addColorStop(0.55, '#1a1045'); gr.addColorStop(0.8, '#3a1a6a'); gr.addColorStop(1, '#0b0820');
    g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    // lane field
    const W = 12 * LANE_WIDTH;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: true,
      uniforms: { uW: { value: W }, uL: { value: LANE_LENGTH } },
      vertexShader: `varying vec3 vW; void main(){ vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vW; uniform float uW, uL;
        void main(){
          float u = (vW.x / uW + 0.5) * 12.0;
          float f = abs(fract(u + 0.5) - 0.5); float aa = fwidth(u);
          float minor = 1.0 - smoothstep(0.0, aa * 1.2, f);
          float f2 = abs(fract(u * 0.5 + 0.5) - 0.5) * 2.0; float major = 1.0 - smoothstep(0.0, aa * 1.5, f2);
          float edge = 1.0 - smoothstep(0.0, aa*2.5, min(abs(u), abs(u - 12.0)));
          float zf = smoothstep(-uL, -uL*0.6, vW.z);
          vec3 base = mix(vec3(0.01,0.008,0.03), vec3(0.025,0.018,0.06), zf);
          vec3 c = base + vec3(0.35,0.4,0.9) * minor * 0.05 + vec3(0.5,0.7,1.0) * major * 0.14 + vec3(0.4,0.9,1.0) * edge * 0.9;
          float jl = exp(-abs(vW.z) * 22.0); c += vec3(0.6, 0.95, 1.0) * jl * 1.6;
          c += vec3(0.9,0.3,0.9) * exp(-abs(vW.z) * 4.0) * 0.06;
          gl_FragColor = vec4(c, 0.96 * mix(0.4, 1.0, zf));
          #include <colorspace_fragment>
        }`,
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.1, LANE_LENGTH + 4), mat);
    plane.rotation.x = -Math.PI / 2; plane.position.z = -LANE_LENGTH / 2 + 2; plane.renderOrder = 0;
    scene.add(plane);
  }
  update() {}
}
