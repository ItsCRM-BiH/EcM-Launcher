/* EcM Launcher - benchmark sintetic GPU.
   Randeaza o scena ray-marched intr-un framebuffer la rezolutia aleasa (nu la marimea ferestrei),
   sincronizeaza dupa fiecare cadru ca sa masoare timpul real al GPU-ului, apoi copiaza
   o imagine micsorata in canvasul de previzualizare. Nu e limitat de VSync. */
(function () {
  const VS = `#version 300 es
  in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

  const FS = (steps, shadows, ao, refl) => `#version 300 es
  precision highp float;
  uniform vec2 res; uniform float t; out vec4 o;
  float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
  float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
  float fbm(vec2 p){ float v=0.,a=.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=.5; } return v; }
  float sdBox(vec3 p, vec3 b){ vec3 q=abs(p)-b; return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.); }
  vec2 map(vec3 p){
    float ground = p.y - fbm(p.xz*.25)*1.6;
    vec3 c = p; c.xz = mod(c.xz+4.,8.)-4.;
    vec2 id = floor((p.xz+4.)/8.);
    float h = 1.5 + hash(id)*5.;
    float tower = sdBox(c-vec3(0.,h*.5,0.), vec3(1.1,h*.5,1.1));
    float orb = length(c-vec3(0.,h+1.2+sin(t*2.+id.x)*.4,0.)) - .8;
    vec2 r = vec2(ground, 0.);
    if (tower < r.x) r = vec2(tower, 1.);
    if (orb < r.x) r = vec2(orb, 2.);
    return r;
  }
  vec3 nrm(vec3 p){ vec2 e=vec2(.002,0.); return normalize(vec3(map(p+e.xyy).x-map(p-e.xyy).x,map(p+e.yxy).x-map(p-e.yxy).x,map(p+e.yyx).x-map(p-e.yyx).x)); }
  vec2 march(vec3 ro, vec3 rd){ float d=0.; float m=-1.;
    for(int i=0;i<${steps};i++){ vec2 h=map(ro+rd*d); if(h.x<.001*d){ m=h.y; break; } d+=h.x*.8; if(d>90.) break; }
    return vec2(d,m); }
  float shadow(vec3 ro, vec3 rd){ float r=1., d=.05;
    for(int i=0;i<${shadows};i++){ float h=map(ro+rd*d).x; r=min(r,10.*h/d); d+=clamp(h,.05,.6); if(r<.01||d>30.) break; }
    return clamp(r,0.,1.); }
  float occl(vec3 p, vec3 n){ float a=0., s=1.;
    for(int i=1;i<=${ao};i++){ float h=.08*float(i); a+=(h-map(p+n*h).x)*s; s*=.75; } return clamp(1.-2.*a,0.,1.); }
  vec3 shade(vec3 ro, vec3 rd, vec2 h){
    vec3 sky = mix(vec3(.55,.65,.9), vec3(.08,.1,.22), clamp(rd.y*2.,0.,1.));
    if(h.y<0.) return sky;
    vec3 p=ro+rd*h.x, n=nrm(p), L=normalize(vec3(.6,.7,.3));
    vec3 alb = h.y<.5 ? mix(vec3(.25,.3,.2), vec3(.5,.45,.38), fbm(p.xz)) : h.y<1.5 ? vec3(.35,.38,.45) : vec3(1.,.55,.2);
    float dif = max(dot(n,L),0.) * ${shadows > 0 ? "shadow(p+n*.02,L)" : "1."};
    float amb = ${ao > 0 ? "occl(p,n)" : "1."};
    vec3 col = alb*(dif*vec3(1.3,1.15,1.) + amb*.35*vec3(.5,.6,.9));
    if(h.y>1.5) col += vec3(1.,.5,.15)*1.5;
    return mix(col, sky, 1.-exp(-.0006*h.x*h.x));
  }
  void main(){
    vec2 uv = (gl_FragCoord.xy-.5*res)/res.y;
    vec3 ro = vec3(t*3., 6.+sin(t*.4)*1.5, t*1.3);
    vec3 ta = ro + vec3(cos(t*.2), -.35, sin(t*.2)+1.);
    vec3 f=normalize(ta-ro), r=normalize(cross(vec3(0,1,0),f)), u=cross(f,r);
    vec3 rd = normalize(f*1.6 + uv.x*r + uv.y*u);
    vec2 h = march(ro, rd);
    vec3 col = shade(ro, rd, h);
    ${refl ? `if(h.y>.5 && h.y<1.5){ vec3 p=ro+rd*h.x, n=nrm(p); vec3 r2=reflect(rd,n);
      vec2 h2=march(p+n*.02, r2); col = mix(col, shade(p+n*.02, r2, h2), .35); }` : ""}
    o = vec4(pow(col, vec3(.4545)), 1.);
  }`;

  const LOADS = {
    light: { steps: 64, shadows: 0, ao: 0, refl: false },
    medium: { steps: 110, shadows: 24, ao: 4, refl: false },
    heavy: { steps: 160, shadows: 40, ao: 5, refl: true },
  };

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  let running = false;
  let stopReason = null; // "hang" | "lost" | "hidden" | null (oprit de utilizator)

  /** Ruleaza benchmark-ul. onProgress(fractie, fpsCurent) ; returneaza {avg, low1, score, frames}. */
  async function run(opts) {
    if (running) throw new Error("busy");
    try {
      return await runInner(opts);
    } finally {
      running = false; // orice eroare (shader, driver) elibereaza benchmark-ul
    }
  }

  async function runInner({ canvas, width, height, load, seconds, onProgress }) {
    running = true;
    stopReason = null;
    const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false, powerPreference: "high-performance" });
    if (!gl) { running = false; throw new Error("WebGL2 indisponibil"); }

    const maxRb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    if (width > maxRb || height > maxRb) { running = false; throw new Error(`Max ${maxRb}px`); }

    const onLost = (e) => { e.preventDefault(); stopReason = "lost"; running = false; };
    const onHidden = () => { if (document.hidden) { stopReason = "hidden"; running = false; } };
    canvas.addEventListener("webglcontextlost", onLost);
    document.addEventListener("visibilitychange", onHidden);
    const cleanupListeners = () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", onHidden);
    };
    if (gl.isContextLost()) { cleanupListeners(); running = false; throw new Error("context lost"); }

    // Cadrul se deseneaza in benzi de ~1 MP: o singura comanda uriasa la 4K/8K
    // poate depasi limita de 2 s a driverului (TDR pe Windows) si reseta placa video.
    const strips = Math.max(1, Math.ceil((width * height) / 1_000_000));
    const stripH = Math.ceil(height / strips);

    const L = LOADS[load] || LOADS.medium;
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS(L.steps, L.shadows, L.ao, L.refl)));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) {
      cleanupListeners();
      gl.deleteProgram(prog);
      throw e;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    // Framebuffer off-screen la rezolutia testata
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, height);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);

    gl.useProgram(prog);
    const uRes = gl.getUniformLocation(prog, "res");
    const uT = gl.getUniformLocation(prog, "t");
    const px = new Uint8Array(4);

    const times = [];
    const warmup = 2000;
    const total = seconds * 1000 + warmup;
    const t0 = performance.now();
    let simT = 0;

    const frame = () => {
      const s = performance.now();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uRes, width, height);
      gl.uniform1f(uT, simT);
      gl.enable(gl.SCISSOR_TEST);
      for (let y = 0, i = 0; y < height; y += stripH, i++) {
        gl.scissor(0, y, width, Math.min(stripH, height - y));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // asteapta banda
        // daca dupa o banda estimam ca un cadru intreg trece de 2 s, ne oprim imediat
        const spent = performance.now() - s;
        if (spent > 2000 || (spent / (i + 1)) * strips > 2500) { gl.disable(gl.SCISSOR_TEST); return Infinity; }
      }
      gl.disable(gl.SCISSOR_TEST);
      simT += 1 / 60;
      return performance.now() - s;
    };

    try {
      await new Promise((resolve) => {
        const tick = () => {
          const elapsed = performance.now() - t0;
          if (elapsed >= total || !running) return resolve();
          // cate cadre incap in ~14 ms, ca interfata sa ramana fluida
          const budgetStart = performance.now();
          do {
            const dt = frame();
            if (!isFinite(dt) || dt > 2000) { stopReason = "hang"; running = false; return resolve(); }
            if (performance.now() - t0 > warmup) times.push(dt);
          } while (running && performance.now() - budgetStart < 14);
          if (!running) return resolve();

          // copiere micsorata in canvasul vizibil
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
          gl.blitFramebuffer(0, 0, width, height, 0, 0, canvas.width, canvas.height, gl.COLOR_BUFFER_BIT, gl.LINEAR);

          const recent = times.slice(-30);
          const cur = recent.length ? 1000 / (recent.reduce((a, b) => a + b, 0) / recent.length) : 0;
          onProgress && onProgress(Math.min(1, elapsed / total), cur, elapsed < warmup);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    } finally {
      cleanupListeners();
      if (!gl.isContextLost()) {
        gl.deleteFramebuffer(fb); gl.deleteRenderbuffer(rb); gl.deleteBuffer(buf); gl.deleteProgram(prog);
      }
    }
    const cancelled = !running;
    running = false;
    if (stopReason) { const r = stopReason; stopReason = null; throw new Error(r); }
    if (cancelled || !times.length) return null;

    const sum = times.reduce((a, b) => a + b, 0);
    const avg = (times.length * 1000) / sum;
    const sorted = [...times].sort((a, b) => b - a);
    const worst = sorted.slice(0, Math.max(1, Math.floor(times.length * 0.01)));
    const low1 = 1000 / (worst.reduce((a, b) => a + b, 0) / worst.length);
    const mp = (width * height) / 1e6;
    const loadMul = { light: 1, medium: 2.2, heavy: 4 }[load] || 1;
    return { avg, low1, frames: times.length, score: Math.round(avg * mp * loadMul * 10) };
  }

  function cancel() { stopReason = null; running = false; }

  window.Bench = { run, cancel, isRunning: () => running };
})();
