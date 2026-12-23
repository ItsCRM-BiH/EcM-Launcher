/* EcM Launcher - logica fara interfata: rezolutii, preseturi, estimare VRAM, argumente. */
(function () {
  const RESOLUTIONS = [
    [1280, 720, "16:9"], [1600, 900, "16:9"], [1920, 1080, "16:9"], [2560, 1440, "16:9"],
    [3200, 1800, "16:9"], [3840, 2160, "16:9"], [5120, 2880, "16:9"], [7680, 4320, "16:9"],
    [1280, 800, "16:10"], [1440, 900, "16:10"], [1680, 1050, "16:10"], [1920, 1200, "16:10"],
    [2560, 1600, "16:10"], [2880, 1800, "16:10"],
    [2560, 1080, "21:9"], [3440, 1440, "21:9"], [3840, 1600, "21:9"], [5120, 2160, "21:9"],
    [3840, 1080, "32:9"], [5120, 1440, "32:9"],
    [1024, 768, "4:3"], [1280, 960, "4:3"], [1600, 1200, "4:3"],
    [1280, 1024, "5:4"],
  ].map(([w, h, a]) => ({ w, h, aspect: a, label: `${w} × ${h}` }));

  const ASPECTS = ["all", "16:9", "16:10", "21:9", "32:9", "4:3", "5:4"];
  const Q = ["low", "medium", "high", "ultra"];

  // Definitia fiecarei setari: tip, optiuni, grup. Interfata se genereaza din asta.
  const SETTINGS = [
    { key: "resolution", group: "display", type: "resolution" },
    { key: "displayMode", group: "display", type: "select", options: ["fullscreen", "borderless", "windowed"] },
    { key: "fpsCap", group: "display", type: "select", options: [30, 40, 60, 90, 120, 144, 165, 240, 0] },
    { key: "vsync", group: "display", type: "bool" },
    { key: "renderScale", group: "upscaling", type: "range", min: 50, max: 200, step: 5, unit: "%" },
    { key: "upscaler", group: "upscaling", type: "select", options: ["off", "fsr", "dlss", "xess"] },
    { key: "frameGen", group: "upscaling", type: "bool" },
    { key: "aa", group: "upscaling", type: "select", options: ["off", "fxaa", "taa", "msaa"] },
    { key: "textures", group: "quality", type: "select", options: Q },
    { key: "shadows", group: "quality", type: "select", options: Q },
    { key: "reflections", group: "quality", type: "select", options: Q },
    { key: "ao", group: "quality", type: "select", options: Q },
    { key: "drawDistance", group: "quality", type: "select", options: Q },
    { key: "rayTracing", group: "quality", type: "select", options: ["off", "low", "high"] },
  ];

  const base = {
    width: 1920, height: 1080, displayMode: "fullscreen", fpsCap: 60, vsync: false,
    renderScale: 100, upscaler: "off", frameGen: false, aa: "taa",
    textures: "high", shadows: "high", reflections: "medium", ao: "medium", drawDistance: "high", rayTracing: "off",
  };

  // Preseturile nu schimba rezolutia (doar "Handheld", gandit pentru ecrane 1280×800).
  const PRESETS = {
    maxfps: { fpsCap: 0, vsync: false, renderScale: 67, upscaler: "fsr", frameGen: true, aa: "fxaa",
      textures: "low", shadows: "low", reflections: "low", ao: "low", drawDistance: "low", rayTracing: "off" },
    performance: { fpsCap: 144, vsync: false, renderScale: 77, upscaler: "fsr", frameGen: false, aa: "taa",
      textures: "medium", shadows: "low", reflections: "low", ao: "low", drawDistance: "medium", rayTracing: "off" },
    balanced: { fpsCap: 90, vsync: false, renderScale: 85, upscaler: "fsr", frameGen: false, aa: "taa",
      textures: "high", shadows: "medium", reflections: "medium", ao: "medium", drawDistance: "high", rayTracing: "off" },
    quality: { fpsCap: 60, vsync: true, renderScale: 100, upscaler: "off", frameGen: false, aa: "taa",
      textures: "ultra", shadows: "high", reflections: "high", ao: "high", drawDistance: "ultra", rayTracing: "low" },
    ultra: { fpsCap: 60, vsync: true, renderScale: 100, upscaler: "off", frameGen: false, aa: "taa",
      textures: "ultra", shadows: "ultra", reflections: "ultra", ao: "ultra", drawDistance: "ultra", rayTracing: "high" },
    handheld: { width: 1280, height: 800, displayMode: "fullscreen", fpsCap: 40, vsync: true, renderScale: 75,
      upscaler: "fsr", frameGen: false, aa: "taa", textures: "medium", shadows: "low", reflections: "low",
      ao: "low", drawDistance: "medium", rayTracing: "off" },
  };
  const PRESET_ORDER = ["maxfps", "performance", "balanced", "quality", "ultra", "handheld"];

  // Profiluri care imita setarile versiunilor de consola. Pastreaza rezolutia monitorului
  // si folosesc scala de randare + upscaling, ca pe console.
  Object.assign(PRESETS, {
    seriess: { fpsCap: 60, vsync: true, renderScale: 67, upscaler: "fsr", frameGen: false, aa: "taa",
      textures: "medium", shadows: "medium", reflections: "low", ao: "medium", drawDistance: "medium", rayTracing: "off" },
    seriesx: { fpsCap: 60, vsync: true, renderScale: 77, upscaler: "fsr", frameGen: false, aa: "taa",
      textures: "high", shadows: "high", reflections: "medium", ao: "high", drawDistance: "high", rayTracing: "off" },
    ps5pro: { fpsCap: 60, vsync: true, renderScale: 85, upscaler: "fsr", frameGen: false, aa: "taa",
      textures: "ultra", shadows: "high", reflections: "high", ao: "high", drawDistance: "ultra", rayTracing: "low" },
  });
  const CONSOLE_ORDER = ["seriess", "seriesx", "ps5pro"];

  function applyPreset(gfx, id) {
    return { ...gfx, ...PRESETS[id] };
  }

  /** Ce preset se potriveste exact cu setarile curente (sau "custom"). */
  function matchPreset(gfx) {
    for (const id of [...PRESET_ORDER, ...CONSOLE_ORDER]) {
      const p = PRESETS[id];
      if (Object.keys(p).every((k) => gfx[k] === p[k])) return id;
    }
    return "custom";
  }

  /* ---------------- Estimare VRAM ----------------
     Model aproximativ, transparent, construit din bucati: tampoane de randare
     (proportionale cu pixelii), texturi, umbre, geometrie, ray tracing si extra
     pentru upscaling / frame generation. Nu e exact pentru un joc anume,
     dar arata corect directia si ordinul de marime. */
  const MiB = 1024 * 1024;
  function estimateVram(g) {
    const qi = (v) => Math.max(0, Q.indexOf(v));
    const outPx = g.width * g.height;
    const scale = g.upscaler === "off" ? Math.min(g.renderScale, 200) : Math.min(g.renderScale, 100);
    const rPx = outPx * (scale / 100) ** 2;

    const parts = {};
    parts.engine = 700;
    parts.buffers = (rPx * (20 + 4 * qi(g.ao) + 6 * qi(g.reflections))) / MiB + (outPx * (4 * 3 + 8)) / MiB;
    parts.textures = [900, 1800, 3200, 5200][qi(g.textures)];
    parts.shadows = [96, 256, 640, 1280][qi(g.shadows)];
    parts.geometry = [250, 450, 750, 1100][qi(g.drawDistance)];
    parts.rayTracing = g.rayTracing === "off" ? 0 : (g.rayTracing === "low" ? 900 : 1700) + (rPx * 8) / MiB;
    parts.aa = g.aa === "taa" ? (rPx * 8) / MiB : g.aa === "msaa" ? (rPx * 12) / MiB : 0;
    parts.upscaler = g.upscaler === "off" ? 0 : 120 + (outPx * 8) / MiB;
    parts.frameGen = g.frameGen ? 250 + (outPx * 12) / MiB : 0;

    for (const k in parts) parts[k] = Math.round(parts[k]);
    const total = Object.values(parts).reduce((a, b) => a + b, 0);
    return { total, parts };
  }

  /** Coboara setarile pas cu pas pana cand estimarea incape in 90% din VRAM. */
  function trimToFit(gfx, availableMb) {
    const target = availableMb * 0.9;
    let g = { ...gfx };
    const down = (key, list) => {
      const i = list.indexOf(g[key]);
      if (i > 0) { g[key] = list[i - 1]; return true; }
      return false;
    };
    const steps = [
      () => down("rayTracing", ["off", "low", "high"]),
      () => (g.textures === "ultra" ? down("textures", Q) : false),
      () => (g.frameGen ? ((g.frameGen = false), true) : false),
      () => (["high", "ultra"].includes(g.shadows) ? down("shadows", Q) : false),
      () => (["high", "ultra"].includes(g.drawDistance) ? down("drawDistance", Q) : false),
      () => (g.renderScale > 100 ? ((g.renderScale = Math.max(100, g.renderScale - 25)), true) : false),
      () => (g.textures === "high" ? down("textures", Q) : false),
      () => (g.aa === "msaa" ? ((g.aa = "taa"), true) : false),
      () => down("reflections", Q),
      () => (g.renderScale > 50 ? ((g.renderScale = Math.max(50, g.renderScale - 10)),
        g.upscaler === "off" && (g.upscaler = "fsr"), true) : false),
      () => down("shadows", Q),
      () => down("ao", Q),
      () => down("textures", Q),
      () => down("drawDistance", Q),
    ];
    let guard = 0;
    while (estimateVram(g).total > target && guard++ < 60) {
      if (!steps.some((s) => s())) break;
    }
    return g;
  }

  /* ---------------- Argumente si variabile de mediu ---------------- */
  const TEMPLATES = {
    none: "",
    unity: "-screen-width {width} -screen-height {height} -screen-fullscreen {fullscreen01} {unityBorderless}",
    unreal: "-ResX={width} -ResY={height} {ueMode}",
    source: "-w {width} -h {height} {sourceMode} +fps_max {fpsOrZero}",
    custom: "",
  };

  function tokens(g, preset) {
    const fs = g.displayMode === "fullscreen";
    return {
      width: g.width, height: g.height,
      fps: g.fpsCap || "", fpsOrZero: g.fpsCap || 0, fpsOrMax: g.fpsCap || 999,
      vsync01: g.vsync ? 1 : 0, fullscreen01: fs ? 1 : 0, windowed01: fs ? 0 : 1,
      displayMode: g.displayMode, renderScale: g.renderScale, upscaler: g.upscaler,
      textures: g.textures, shadows: g.shadows, reflections: g.reflections, ao: g.ao,
      drawDistance: g.drawDistance, rayTracing: g.rayTracing, aa: g.aa, preset,
      quality: Q.indexOf(g.textures),
      unityBorderless: g.displayMode === "borderless" ? "-popupwindow" : "",
      ueMode: fs ? "-FULLSCREEN" : "-WINDOWED",
      sourceMode: fs ? "-fullscreen" : g.displayMode === "borderless" ? "-windowed -noborder" : "-windowed",
    };
  }

  /** Imparte un sir in argumente, respectand ghilimelele. */
  function splitArgs(str) {
    const out = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(str || ""))) out.push(m[1] ?? m[2] ?? m[3]);
    return out;
  }

  function expand(template, tk) {
    return template.replace(/\{(\w+)\}/g, (all, k) => (k in tk ? String(tk[k]) : all));
  }

  function buildLaunch(game, isWindows) {
    const g = game.graphics;
    const preset = matchPreset(g);
    const tk = tokens(g, preset);
    const template = game.engine === "custom" ? game.argTemplate || "" : TEMPLATES[game.engine] || "";
    const args = [...splitArgs(expand(template, tk)), ...splitArgs(expand(game.extraArgs || "", tk))];

    const env = {
      ECM_WIDTH: String(g.width), ECM_HEIGHT: String(g.height), ECM_FPS_CAP: String(g.fpsCap),
      ECM_PRESET: preset, ECM_DISPLAY_MODE: g.displayMode, ECM_RENDER_SCALE: String(g.renderScale),
    };
    if (!isWindows && g.fpsCap > 0) env.DXVK_FRAME_RATE = String(g.fpsCap); // limitator DXVK (Wine/Proton)
    if (!isWindows && g.fpsCap > 0) env.VKD3D_FRAME_RATE = String(g.fpsCap);
    for (const line of (game.env || "").split(/\r?\n/)) {
      const i = line.indexOf("=");
      // valorile pot folosi aceleasi variabile ca argumentele, ex. LARP_RESOLUTION={width}x{height}
      if (i > 0) env[line.slice(0, i).trim()] = expand(line.slice(i + 1).trim(), tk);
    }
    const wrapper = isWindows ? [] : splitArgs(game.wrapper);
    return { args, env, wrapper, preset };
  }

  window.Engine = {
    RESOLUTIONS, ASPECTS, SETTINGS, PRESETS, PRESET_ORDER, CONSOLE_ORDER, TEMPLATES, base,
    applyPreset, matchPreset, estimateVram, trimToFit, buildLaunch, splitArgs,
  };
})();
