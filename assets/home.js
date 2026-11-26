// Homepage particle sphere (moved out of index.html so the page needs no inline script).
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

/* ---------- device tier ---------- */
const W0 = Math.min(innerWidth, innerHeight * 1.6);
const TIER = innerWidth < 700 ? 'mobile' : innerWidth < 1100 ? 'tablet' : 'desktop';
const CFG = { desktop: { n: 150000, dpr: 2 }, tablet: { n: 100000, dpr: 1.75 }, mobile: { n: 70000, dpr: 1.5 } }[TIER];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, CFG.dpr));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
const sculpture = new THREE.Group();
scene.add(sculpture);

/* =====================================================================
   Particle sculpture — three nested, crumpled shells.
   Every particle has a home direction on a sphere. In the shader the
   direction slides across the surface (the flow), the surface is pushed
   out by warped ridged noise (the folds), and holes are cut where a mask
   noise falls below a threshold (the torn, petal-like edges).
   ===================================================================== */
const N = CFG.n;
const dir = new Float32Array(N * 3), shell = new Float32Array(N), seed = new Float32Array(N), size = new Float32Array(N), shed = new Float32Array(N);
const SHARE = [0.22, 0.34, 0.44];   // inner, middle, outer
for (let i = 0; i < N; i++) {
  const z = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  dir[i * 3] = r * Math.cos(a); dir[i * 3 + 1] = r * Math.sin(a); dir[i * 3 + 2] = z;
  const u = Math.random();
  shell[i] = u < SHARE[0] ? 0 : u < SHARE[0] + SHARE[1] ? 1 : 2;
  seed[i] = Math.random();
  size[i] = 0.7 + Math.random() * 0.6;
  shed[i] = Math.random() < 0.06 ? 1 : 0;
}
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(dir, 3));
geo.setAttribute('aShell', new THREE.BufferAttribute(shell, 1));
geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
geo.setAttribute('aShed', new THREE.BufferAttribute(shed, 1));

const SNOISE = /* glsl */`
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

const uniforms = {
  uTime: { value: 0 }, uScale: { value: 1 }, uIntro: { value: 0 },
  uMouse: { value: new THREE.Vector3(99, 99, 0) }, uMouseOn: { value: 0 }
};
const mat = new THREE.ShaderMaterial({
  uniforms,
  vertexShader: SNOISE + /* glsl */`
    uniform float uTime, uScale, uIntro, uMouseOn;
    uniform vec3 uMouse;
    attribute float aShell, aSeed, aSize, aShed;
    varying float vShade, vAlpha;

    float hash(float n){ return fract(sin(n) * 43758.5453123); }

    // rotate v about unit axis k by angle a
    vec3 rot(vec3 v, vec3 k, float a){ float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }

    // folded surface: domain-warped ridged noise, one field per shell
    float surf(vec3 d, float sh){
      vec3 q = d * 0.85 + vec3(sh * 5.7, sh * 2.3, -sh * 3.1);
      float t = uTime;
      vec3 w = vec3(snoise(q * 0.7 + vec3(0.0, 0.0, t * 0.04)),
                    snoise(q * 0.7 + vec3(13.1, 0.0, -t * 0.035)),
                    snoise(q * 0.7 + vec3(0.0, 27.7, t * 0.03)));
      float n = snoise(q * 1.05 + w * 0.75 + vec3(t * 0.02));
      float ridge = 1.0 - abs(n);                    // broad folds with sharp crease lines
      ridge = pow(ridge, 2.5);
      float base = 0.8 + sh * 0.12;
      return base + ridge * (0.34 + sh * 0.06) + w.x * 0.1;
    }
    float holes(vec3 d, float sh){
      vec3 q = d * 1.15 + vec3(sh * 9.3 + 40.0);
      return snoise(q + vec3(uTime * 0.03, -uTime * 0.02, 0.0)) + 0.3 * snoise(q * 2.2 - uTime * 0.02);
    }

    void main(){
      float sh = aShell;
      vec3 d = normalize(position);

      // flow: particles glide across the surface in slow, banded currents
      vec3 axis = normalize(vec3(0.35 * sin(uTime * 0.05 + sh * 2.0), 1.0, 0.3 * cos(uTime * 0.043 + sh)));
      float band = dot(d, axis);
      float speed = (0.06 + 0.05 * sin(band * 4.0 + sh * 1.7)) * (sh == 1.0 ? -1.0 : 1.0);
      d = rot(d, axis, uTime * speed + aSeed * 0.02);
      vec3 axis2 = normalize(vec3(1.0, 0.25 * sin(uTime * 0.03), 0.4));
      d = rot(d, axis2, sin(uTime * 0.07 + dot(d, axis2) * 3.0 + sh) * 0.12);

      float r = surf(d, sh);
      vec3 p = d * r;

      // surface normal from neighbouring samples
      vec3 tA = normalize(cross(d, abs(d.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
      vec3 tB = cross(d, tA);
      const float e = 0.02;
      vec3 dA = normalize(d + tA * e), dB = normalize(d + tB * e);
      vec3 n = normalize(cross(dA * surf(dA, sh) - p, dB * surf(dB, sh) - p));
      if (dot(n, d) < 0.0) n = -n;

      // torn, petal-like openings (outer shells are more open)
      float thr = sh == 2.0 ? 0.05 : sh == 1.0 ? -0.3 : -0.75;
      float m = holes(d, sh);
      float keep = smoothstep(thr, thr + 0.14, m);

      // particles that come loose at the torn edges and drift away
      float fly = 0.0;
      if (aShed > 0.5) {
        float ph = fract(uTime * 0.07 + aSeed * 7.0);
        fly = pow(ph, 1.4);
        p += (d * 0.9 + vec3(0.35, 0.25, 0.0)) * fly * 0.75;
        p += 0.08 * vec3(sin(ph * 9.0 + aSeed * 40.0), cos(ph * 7.0 + aSeed * 30.0), sin(ph * 8.0));
        keep = max(keep, (1.0 - smoothstep(thr - 0.2, thr + 0.1, m)) * (1.0 - fly));
      }

      // individual shimmer
      p += 0.006 * vec3(sin(uTime * 1.3 + aSeed * 60.0), cos(uTime * 1.1 + aSeed * 50.0), sin(uTime * 0.9 + aSeed * 70.0));

      // assemble on load
      float k = clamp(uIntro * 1.4 - aSeed * 0.4, 0.0, 1.0); k = 1.0 - pow(1.0 - k, 3.0);
      p = mix(normalize(position) * (3.0 + hash(aSeed * 91.0) * 4.0), p, k);

      vec4 world = modelMatrix * vec4(p, 1.0);

      // cursor: soft dent in the surface
      vec3 dm = world.xyz - uMouse; dm.z *= 0.6;
      float f = exp(-dot(dm, dm) / 0.35) * uMouseOn;
      world.xyz += normalize(dm + 1e-4) * f * 0.22;

      vec4 mv = viewMatrix * world;
      gl_Position = projectionMatrix * mv;

      // lighting: key from upper-left front, so the lower-right falls into black
      vec3 N = normalize(mat3(modelMatrix) * n);
      vec3 V = normalize(cameraPosition - world.xyz);
      if (dot(N, V) < 0.0) N = -N;
      vec3 L = normalize(vec3(-0.75, 0.6, 0.55));
      float diff = max(dot(N, L), 0.0);
      float spec = pow(max(dot(reflect(-L, N), V), 0.0), 16.0);
      float ao = 0.45 + 0.55 * smoothstep(0.75, 1.15, r) * (sh == 0.0 ? 0.7 : 1.0);
      vShade = (pow(diff, 1.6) * 0.95 + spec * 0.35) * ao + 0.025;
      // the lower-right of the form sinks into black
      vec3 dirW = normalize(mat3(modelMatrix) * d);
      float away = dot(dirW, normalize(vec3(0.78, -0.45, -0.25)));
      vShade *= 1.0 - 0.85 * smoothstep(-0.25, 0.75, away);
      vShade = mix(vShade, 0.35, fly * 0.5);

      vAlpha = keep * (1.0 - fly * 0.6) * smoothstep(0.0, 0.25, k);
      float s = aSize * (0.8 + vShade * 0.5) * (1.0 - fly * 0.5);
      gl_PointSize = s * 0.0135 * uScale / -mv.z * step(0.5, vAlpha);
    }`,
  fragmentShader: /* glsl */`
    varying float vShade, vAlpha;
    void main(){
      vec2 c = gl_PointCoord * 2.0 - 1.0;
      float r2 = dot(c, c);
      if (r2 > 1.0 || vAlpha < 0.5) discard;
      vec3 dark  = vec3(0.035, 0.045, 0.05);
      vec3 lit   = vec3(0.72, 0.88, 0.89);
      vec3 col = mix(dark, lit, clamp(vShade, 0.0, 1.2));
      gl_FragColor = vec4(col * (1.0 - r2 * 0.25), 1.0);
    }`
});
const points = new THREE.Points(geo, mat);
points.frustumCulled = false;
sculpture.add(points);

/* ---------- layout: round form, set slightly right of centre ---------- */
const target = new THREE.Vector3(), camBase = new THREE.Vector3();
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const R = 1.35;
  const narrow = camera.aspect < 0.9;
  const d = narrow ? R / 0.8 / (tanH * camera.aspect) : R / 0.72 / tanH;
  const offX = narrow ? 0 : Math.min(1.25, tanH * d * camera.aspect * 0.22);
  const lift = narrow ? tanH * d * 0.3 : 0;
  sculpture.position.set(offX, 0, 0);
  target.set(0, -lift, 0);
  camBase.set(0, 0.15 - lift, d);
  camera.position.copy(camBase);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  uniforms.uScale.value = renderer.domElement.height * 0.5 / tanH;
}
addEventListener('resize', resize);
resize();

/* ---------- interaction ---------- */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const hit = new THREE.Vector3(), mouseW = new THREE.Vector3(99, 99, 0), par = new THREE.Vector2();
const cursorEl = document.getElementById('cursor');
let mouseOn = 0;
addEventListener('pointermove', e => {
  cursorEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
  cursorEl.classList.add('on');
  ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (ray.ray.intersectPlane(plane, hit)) mouseW.copy(hit);
  mouseOn = 1;
});
document.addEventListener('pointerleave', () => { mouseOn = 0; cursorEl.classList.remove('on'); });
addEventListener('touchend', () => { mouseOn = 0; });

/* ---------- loop ---------- */
document.getElementById('pcount').textContent = N.toLocaleString();
const $time = document.getElementById('r-time');
const clock = new THREE.Clock();
let t = 0, frame = 0;
setTimeout(() => document.getElementById('loader').classList.add('gone'), 300);

function tick() {
  const dt = Math.min(clock.getDelta(), 1 / 30);
  t += dt * (reduceMotion ? 0.35 : 1);
  uniforms.uTime.value = t;
  uniforms.uIntro.value = reduceMotion ? 1 : Math.min(1, uniforms.uIntro.value + dt * 0.4);
  uniforms.uMouseOn.value += (mouseOn - uniforms.uMouseOn.value) * 0.05;
  uniforms.uMouse.value.lerp(mouseW, 0.12);

  par.x += (ndc.x * uniforms.uMouseOn.value - par.x) * 0.03;
  par.y += (ndc.y * uniforms.uMouseOn.value - par.y) * 0.03;
  sculpture.rotation.y = t * 0.045 + par.x * 0.25;
  sculpture.rotation.x = Math.sin(t * 0.03) * 0.12 - par.y * 0.15;
  sculpture.rotation.z = Math.sin(t * 0.021) * 0.06;
  sculpture.updateMatrixWorld();

  renderer.render(scene, camera);
  if (frame++ % 4 === 0) {
    const mm = Math.floor(t / 60), ss = t % 60;
    $time.textContent = String(mm).padStart(2, '0') + ':' + ss.toFixed(2).padStart(5, '0');
  }
  requestAnimationFrame(tick);
}
tick();
