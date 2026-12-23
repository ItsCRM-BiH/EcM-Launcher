/* EcM Launcher - interfata. */
(function () {
  const { t } = I18N;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const isTauri = !!window.__TAURI__;
  const isWindows = navigator.userAgent.includes("Windows");

  /* ---------- puntea catre backend (cu simulare cand rulam in browser) ---------- */
  const mock = {
    system_info: async () => ({ os: "Demo OS", os_version: "1.0", cpu: "Demo CPU 8-Core", cpu_cores: 16, ram_mb: 32768,
      gpus: [{ name: "Demo GPU", vendor: "NVIDIA", vram_mb: 12288, source: "demo" }] }),
    load_settings: async () => { try { return { settings: JSON.parse(localStorage.getItem("ecm") || "null"), recovered: null }; } catch { return { settings: null, recovered: "reset" }; } },
    save_settings: async ({ settings }) => localStorage.setItem("ecm", JSON.stringify(settings)),
    pick_executable: async () => (isWindows ? "C:\\Games\\Demo\\demo.exe" : "/home/user/Games/demo/demo.exe"),
    launch_game: async () => ({ pid: 1234, tracked: true }),
    running_games: async () => [],
    stop_game: async () => {},
    check_paths: async ({ paths }) => paths.map(() => true),
    open_log_dir: async () => {},
    pick_folder: async () => (isWindows ? "C:\\Users\\demo\\Documents\\My Games\\Demo" : "/home/user/.local/share/demo"),
    take_pending_launch: async () => null,
    app_meta: async () => ({ version: "0.2.0", repo: "ItsCRM-BiH/EcM-Launcher", os: "demo" }),
    backup_saves: async () => ({ id: String(Date.now()), date: Date.now() / 1000, label: "", sizeBytes: 123456, files: 4 }),
    list_backups: async () => [{ id: "1", date: Date.now() / 1000 - 3600, label: "auto", sizeBytes: 2400000, files: 12 },
      { id: "2", date: Date.now() / 1000 - 86400, label: "", sizeBytes: 2300000, files: 12 }],
    restore_backup: async () => {}, delete_backup: async () => {}, backups_dir: async () => "/tmp",
    create_shortcut: async ({ name }) => `Desktop/${name}.lnk`,
    diagnose_exe: async () => ({ arch: "x64", imports: 9, missing: [
      { dll: "MSVCP140.dll", component: "Visual C++ 2015–2022 (x64)", url: "https://aka.ms/vs/17/release/vc_redist.x64.exe" },
      { dll: "d3dx9_43.dll", component: "DirectX End-User Runtime (June 2010)", url: "https://www.microsoft.com/download/details.aspx?id=35" }] }),
    runtime_status: async () => [
      { id: "vc64", name: "Visual C++ 2015–2022 (x64)", installed: true, detail: "v14.40", url: "https://aka.ms/vs/17/release/vc_redist.x64.exe" },
      { id: "dx", name: "DirectX End-User Runtime (jocuri vechi)", installed: false, detail: "d3dx9 / xinput1_3", url: "https://www.microsoft.com/download/details.aspx?id=35" },
      { id: "dotnet", name: ".NET Desktop Runtime", installed: true, detail: "8.0.11", url: "https://dotnet.microsoft.com/download/dotnet" },
      { id: "webview2", name: "Microsoft Edge WebView2", installed: true, detail: "131.0", url: "" }],
    check_update: async () => ({ current: "0.2.0", latest: "v0.2.0", newer: false, notes: "", page: "", assetName: null, assetUrl: null, assetSize: 0, sha256: null }),
    install_update: async () => {},
    open_url: async ({ url }) => window.open(url, "_blank"),
    log_frontend: async () => {},
    write_game_config: async ({ exe }) => exe + "/../ecm-graphics.json",
    open_folder: async () => {},
  };
  const invoke = (cmd, args = {}) => (isTauri ? window.__TAURI__.core.invoke(cmd, args) : mock[cmd](args));

  /* ---------- stare ---------- */
  const THEMES = {
    midnight: ["#0b0f1a", "#2ee6c7", "#5b73ff"], ember: ["#120c0a", "#ff8a3d", "#ff3d6e"],
    forest: ["#08110d", "#7be36b", "#1fb8a0"], neon: ["#0d0716", "#e94bff", "#6a5cff"],
    arctic: ["#eef2f8", "#0f8bff", "#7a4dff"], mono: ["#0e0e10", "#f2f2f2", "#9a9aa2"],
  };
  const defaults = () => ({
    version: 1, theme: "midnight", lang: navigator.language?.slice(0, 2) in I18N.LANGS ? navigator.language.slice(0, 2) : "ro",
    minimizeOnPlay: true, autoUpdate: true, vramOverrideMb: 0, selectedGameId: null, games: [], benchHistory: [],
    bench: { aspect: "16:9", res: "1920x1080", load: "medium", seconds: 20 },
  });
  let S = defaults();
  let sys = null;
  let meta = { version: "", repo: "", os: "" };
  let update = null;
  const running = new Set();
  const missing = new Set(); // jocuri al caror executabil a fost mutat sau sters

  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 300);
  }
  async function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try { await invoke("save_settings", { settings: S }); }
    catch (e) { toast(String(e), true); }
  }
  async function checkPaths() {
    const res = await invoke("check_paths", { paths: S.games.map((g) => g.exe) }).catch(() => null);
    if (!res) return;
    missing.clear();
    S.games.forEach((g, i) => !res[i] && missing.add(g.id));
    renderLibrary();
  }

  const game = () => S.games.find((g) => g.id === S.selectedGameId) || S.games[0] || null;
  const availableVram = () => S.vramOverrideMb || sys?.gpus?.[0]?.vram_mb || 0;

  /* ---------- utilitare ---------- */
  function toast(msg, error = false) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = "toast" + (error ? " error" : "");
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => (el.hidden = true), 3800);
  }
  const logUi = (level, message) => invoke("log_frontend", { level, message: String(message).slice(0, 2000) }).catch(() => {});
  window.addEventListener("error", (e) => logUi("error", `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => logUi("error", e.reason?.stack || e.reason));

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function fmtTime(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h ? `${h}h ${m}m` : `${m}m`;
  }
  function hueOf(str) { let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  function coverStyle(name) {
    const h = hueOf(name || "?");
    return `background: radial-gradient(120% 90% at 80% 10%, hsl(${(h + 40) % 360} 85% 55% / .9), transparent 60%),
      linear-gradient(160deg, hsl(${h} 70% 38%), hsl(${(h + 200) % 360} 60% 14%));`;
  }
  const tf = (key, vars) => t(key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
  const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(1) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1e3)) + " KB");
  const initials = (n) => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

  /* ================= NAVIGARE ================= */
  function showPage(id) {
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === id));
    $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + id));
    if (id === "graphics") renderGraphics();
    if (id === "system") renderSystem();
    if (id === "runtime") renderRuntime();
  }
  $$(".nav-item").forEach((b) => b.addEventListener("click", () => showPage(b.dataset.page)));

  /* ================= BIBLIOTECA ================= */
  function renderLibrary() {
    const g = game();
    $("#heroBg").setAttribute("style", g ? coverStyle(g.name) : "background: var(--panel)");
    $("#heroTitle").textContent = g ? g.name : t("library.empty");
    $("#heroMeta").innerHTML = g
      ? `<span>⏱ ${t("library.playtime")}: <b>${fmtTime(g.playSeconds || 0)}</b></span>
         <span>${t("library.lastPlayed")}: <b>${g.lastPlayed ? new Date(g.lastPlayed).toLocaleDateString(I18N.lang) : t("library.never")}</b></span>
         <span>${g.launches || 0} ${t("library.launches")}</span>`
      : `<span>${t("library.emptyHint")}</span>`;
    const isMissing = g && missing.has(g.id);
    $("#btnPlay").disabled = !g || isMissing;
    $("#btnPlay").title = isMissing ? t("library.missing") : "";
    $("#missingNote").hidden = !isMissing;
    ["#btnEdit", "#btnFolder", "#btnSaves", "#btnDiag", "#btnShortcut", "#btnGameSettings"].forEach((sel) => ($(sel).disabled = !g));
    $(".console-row").style.display = g ? "" : "none";
    const curP = g ? Engine.matchPreset(g.graphics) : null;
    $("#consoleSeg").innerHTML = Engine.CONSOLE_ORDER.map((id) =>
      `<button data-console="${id}" class="${curP === id ? "active" : ""}">${t("console." + id)}</button>`).join("");
    $$("#consoleSeg button").forEach((b) => b.addEventListener("click", () => setPreset(b.dataset.console)));
    const isRunning = g && running.has(g.id);
    $("#btnPlay").classList.toggle("running", !!isRunning);
    $("#btnPlay").innerHTML = isRunning ? `<span>●</span> ${t("library.running")}` : `<span>▶</span> ${t("library.play")}`;
    $("#btnStop").hidden = !isRunning;

    // preseturi rapide
    const cur = g ? Engine.matchPreset(g.graphics) : null;
    $("#heroPresets").innerHTML = g
      ? Engine.PRESET_ORDER.map((id) => `<button class="chip ${cur === id ? "active" : ""}" data-preset="${id}">${t("preset." + id)}</button>`).join("")
      : "";
    $$("#heroPresets .chip").forEach((c) => c.addEventListener("click", () => setPreset(c.dataset.preset)));

    // grila de jocuri
    $("#gameGrid").innerHTML =
      S.games.map((x) => `
        <div class="game-card ${g && x.id === g.id ? "active" : ""}" data-id="${x.id}">
          <div class="game-cover" style="${coverStyle(x.name)}">${esc(initials(x.name))}</div>
          ${missing.has(x.id) ? `<div class="badge-missing">${t("library.missingShort")}</div>` : ""}
          <div class="game-name">${running.has(x.id) ? "● " : ""}${esc(x.name)}</div>
        </div>`).join("") +
      `<div class="game-card add" id="addCard"><div><span class="plus">＋</span>${t("library.add")}</div></div>`;
    $$("#gameGrid .game-card[data-id]").forEach((c) =>
      c.addEventListener("click", () => { S.selectedGameId = c.dataset.id; save(); renderLibrary(); }));
    $("#addCard").addEventListener("click", () => openEditor(null));
  }

  function setPreset(id) {
    const g = game();
    if (!g) return;
    g.graphics = Engine.applyPreset(g.graphics, id);
    save();
    renderLibrary();
    if ($("#page-graphics").classList.contains("active")) renderGraphics();
  }

  async function play() {
    const g = game();
    if (!g || running.has(g.id)) return;
    const { args, env, wrapper, preset } = Engine.buildLaunch(g, isWindows);
    if (g.autoBackup && g.savesDir) {
      // backup-ul nu trebuie sa impiedice pornirea jocului
      await invoke("backup_saves", { gameId: g.id, savesDir: g.savesDir, label: "auto" })
        .catch((e) => toast(`${t("saves.autoFail")}: ${e}`, true));
    }
    try {
      if (g.writeConfig) {
        const cfg = JSON.stringify({ generator: "EcM Launcher", preset, ...g.graphics }, null, 2);
        await invoke("write_game_config", { exe: g.exe, fileName: "ecm-graphics.json", contents: cfg });
      }
      const res = await invoke("launch_game", { req: { gameId: g.id, exe: g.exe, args, env, wrapper, workingDir: g.workingDir || null } });
      if (res.tracked) running.add(g.id);
      else toast(t("toast.elevated"));
      g.launches = (g.launches || 0) + 1;
      g.lastPlayed = Date.now();
      save();
      renderLibrary();
      if (res.tracked) toast(`${t("toast.launched")}: ${g.name}`);
      if (S.minimizeOnPlay && isTauri) window.__TAURI__.window.getCurrentWindow().minimize().catch(() => {});
    } catch (e) {
      toast(String(e), true);
      checkPaths();
    }
  }

  async function stopGame() {
    const g = game();
    if (!g || !running.has(g.id) || !confirm(t("library.stopConfirm"))) return;
    try { await invoke("stop_game", { gameId: g.id }); }
    catch (e) { toast(String(e), true); }
  }

  if (isTauri) {
    window.__TAURI__.event.listen("game-exited", ({ payload }) => {
      running.delete(payload.gameId);
      const g = S.games.find((x) => x.id === payload.gameId);
      if (g) {
        g.playSeconds = (g.playSeconds || 0) + payload.seconds;
        save();
        const crashed = payload.code !== null && payload.code !== 0 && payload.seconds < 20;
        if (crashed) showDiagnosis(g, payload.code);
        else toast(`${t("toast.exited")}: ${g.name} · ${fmtTime(payload.seconds)}`);
      }
      renderLibrary();
    });
  }

  $("#btnPlay").addEventListener("click", play);
  $("#btnStop").addEventListener("click", stopGame);
  $("#btnEdit").addEventListener("click", () => game() && openEditor(game()));
  $("#btnFolder").addEventListener("click", () => game() && invoke("open_folder", { path: game().exe }).catch((e) => toast(String(e), true)));
  $("#btnAddGame").addEventListener("click", () => openEditor(null));
  $("#btnGameSettings").addEventListener("click", () => showPage("graphics"));
  $("#btnRuntime").addEventListener("click", () => showPage("runtime"));
  $("#btnShortcut").addEventListener("click", async () => {
    const g = game();
    if (!g) return;
    try {
      await invoke("create_shortcut", { gameId: g.id, name: g.name, icon: g.exe });
      toast(t("shortcut.done"));
    } catch (e) { toast(String(e), true); }
  });

  /* ---------- pornire din scurtatura de pe Desktop ---------- */
  function launchById(id) {
    if (!S.games.some((g) => g.id === id)) return toast(t("shortcut.unknown"), true);
    S.selectedGameId = id;
    save();
    showPage("library");
    renderLibrary();
    play();
  }
  if (isTauri) window.__TAURI__.event.listen("launch-request", ({ payload }) => launchById(payload));

  /* ================= EDITOR JOC ================= */
  let editing = null;
  function openEditor(g) {
    editing = g;
    $("#modalTitle").textContent = t(g ? "editor.edit" : "editor.add");
    $("#fName").value = g?.name || "";
    $("#fExe").value = g?.exe || "";
    $("#fEngine").value = g?.engine || "none";
    $("#fWrapper").value = g?.wrapper || "";
    $("#fTemplate").value = g ? (g.engine === "custom" ? g.argTemplate : Engine.TEMPLATES[g.engine]) || "" : "";
    $("#fExtra").value = g?.extraArgs || "";
    $("#fEnv").value = g?.env || "";
    $("#fWorkdir").value = g?.workingDir || "";
    $("#fWriteCfg").checked = !!g?.writeConfig;
    $("#fSaves").value = g?.savesDir || "";
    $("#fAutoBackup").checked = !!g?.autoBackup;
    $("#btnDelete").style.visibility = g ? "visible" : "hidden";
    $("#fWrapper").closest(".field").style.display = isWindows ? "none" : "";
    syncTemplateField();
    $("#gameModal").hidden = false;
    $("#fName").focus();
  }
  function syncTemplateField() {
    const eng = $("#fEngine").value;
    $("#fTemplate").readOnly = eng !== "custom";
    if (eng !== "custom") $("#fTemplate").value = Engine.TEMPLATES[eng] || "";
  }
  $("#fEngine").addEventListener("change", syncTemplateField);
  $("#btnBrowse").addEventListener("click", async () => {
    const p = await invoke("pick_executable");
    if (!p) return;
    $("#fExe").value = p;
    if (!$("#fName").value.trim()) {
      const file = p.split(/[\\/]/).pop().replace(/\.(exe|bat|cmd|lnk|sh|x86_64|AppImage)$/i, "");
      $("#fName").value = file.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    }
  });
  $("#btnBrowseSaves").addEventListener("click", async () => {
    const p = await invoke("pick_folder", { title: t("saves.pick") });
    if (p) $("#fSaves").value = p;
  });
  $("#btnCancel").addEventListener("click", () => ($("#gameModal").hidden = true));
  $("#gameModal").addEventListener("click", (e) => { if (e.target.id === "gameModal") $("#gameModal").hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $$(".modal").forEach((m) => (m.hidden = true)); });

  $("#btnSave").addEventListener("click", () => {
    const exe = $("#fExe").value.trim();
    if (!exe) return toast(t("editor.needExe"), true);
    const data = {
      name: $("#fName").value.trim() || t("editor.newGame"), exe,
      engine: $("#fEngine").value, argTemplate: $("#fEngine").value === "custom" ? $("#fTemplate").value : "",
      wrapper: $("#fWrapper").value.trim(), extraArgs: $("#fExtra").value.trim(), env: $("#fEnv").value,
      workingDir: $("#fWorkdir").value.trim(), writeConfig: $("#fWriteCfg").checked,
      savesDir: $("#fSaves").value.trim(), autoBackup: $("#fAutoBackup").checked,
    };
    if (editing) Object.assign(editing, data);
    else {
      const g = { id: (crypto.randomUUID?.() || String(Date.now())), ...data,
        graphics: Engine.applyPreset({ ...Engine.base }, "balanced"), playSeconds: 0, launches: 0, lastPlayed: null };
      // rezolutia nativa a monitorului, daca o putem afla
      const w = Math.round(screen.width * devicePixelRatio), h = Math.round(screen.height * devicePixelRatio);
      if (w >= 1024 && h >= 600) { g.graphics.width = w; g.graphics.height = h; }
      S.games.push(g);
      S.selectedGameId = g.id;
    }
    $("#gameModal").hidden = true;
    save();
    renderLibrary();
    checkPaths();
  });
  $("#btnDelete").addEventListener("click", () => {
    if (!editing || !confirm(t("editor.confirmDelete"))) return;
    S.games = S.games.filter((g) => g !== editing);
    S.selectedGameId = S.games[0]?.id || null;
    $("#gameModal").hidden = true;
    save();
    renderLibrary();
  });

  /* ================= GRAFICA ================= */
  function optLabel(key, v) {
    if (key === "fpsCap") return v === 0 ? t("opt.unlimited") : `${v} FPS`;
    if (["fsr", "dlss", "xess", "fxaa", "taa", "msaa"].includes(v)) return v.toUpperCase();
    return t("opt." + v);
  }

  function resolutionOptions(g) {
    const list = [...Engine.RESOLUTIONS];
    if (!list.some((r) => r.w === g.width && r.h === g.height)) list.unshift({ w: g.width, h: g.height, aspect: "", label: `${g.width} × ${g.height}` });
    return list.map((r) => `<option value="${r.w}x${r.h}" ${r.w === g.width && r.h === g.height ? "selected" : ""}>${r.label}</option>`).join("");
  }

  function renderGraphics() {
    const g = game();
    const active = g && Engine.CONSOLE_ORDER.includes(Engine.matchPreset(g.graphics)) ? ` · ${t("console.label")}: ${t("console." + Engine.matchPreset(g.graphics))}` : "";
    $("#gfxGameName").textContent = g ? g.name + active : t("graphics.noGame");
    $(".gfx-layout").style.display = g ? "" : "none";
    $("#presetRow").style.display = g ? "" : "none";
    if (!g) return;
    const gfx = g.graphics;
    const cur = Engine.matchPreset(gfx);

    $("#presetRow").innerHTML = Engine.PRESET_ORDER.map((id) => `
      <button class="preset ${cur === id ? "active" : ""}" data-preset="${id}">
        <b>${t("preset." + id)}</b><small>${t("preset." + id + ".d")}</small>
      </button>`).join("");
    $$("#presetRow .preset").forEach((b) => b.addEventListener("click", () => { setPreset(b.dataset.preset); renderGraphics(); }));

    let html = "", lastGroup = null;
    for (const s of Engine.SETTINGS) {
      if (s.group !== lastGroup) { html += `<div class="gfx-group">${t("group." + s.group)}</div>`; lastGroup = s.group; }
      let control = "";
      if (s.type === "resolution") control = `<select data-key="resolution">${resolutionOptions(gfx)}</select>`;
      else if (s.type === "select")
        control = `<select data-key="${s.key}">${s.options.map((o) => `<option value="${o}" ${gfx[s.key] === o ? "selected" : ""}>${optLabel(s.key, o)}</option>`).join("")}</select>`;
      else if (s.type === "bool")
        control = `<select data-key="${s.key}" data-bool="1"><option value="0" ${!gfx[s.key] ? "selected" : ""}>${t("opt.off")}</option><option value="1" ${gfx[s.key] ? "selected" : ""}>${t("opt.on")}</option></select>`;
      else if (s.type === "range")
        control = `<div class="range-wrap"><input type="range" data-key="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" value="${gfx[s.key]}"><span class="range-val">${gfx[s.key]}${s.unit}</span></div>`;
      let warn = "";
      if (s.key === "upscaler" && gfx.upscaler === "dlss" && sys && !sys.gpus.some((x) => x.vendor === "NVIDIA")) warn = `<div class="warn-text">${t("warn.dlss")}</div>`;
      if (s.key === "fpsCap" && isWindows && gfx.fpsCap && g.engine !== "source" && g.engine !== "custom") warn = `<div class="warn-text">${t("warn.fgWin")}</div>`;
      html += `<div class="setting"><span>${t("set." + s.key)}${warn}</span>${control}</div>`;
    }
    $("#gfxSettings").innerHTML = html;

    $$("#gfxSettings [data-key]").forEach((el) => {
      const ev = el.type === "range" ? "input" : "change";
      el.addEventListener(ev, () => {
        const key = el.dataset.key;
        if (key === "resolution") { const [w, h] = el.value.split("x").map(Number); gfx.width = w; gfx.height = h; }
        else if (el.dataset.bool) gfx[key] = el.value === "1";
        else if (el.type === "range") { gfx[key] = Number(el.value); el.nextElementSibling.textContent = el.value + "%"; }
        else gfx[key] = isNaN(Number(el.value)) ? el.value : Number(el.value);
        save();
        if (el.type === "range") { updateVram(); updateCmd(); updatePresetHighlight(); }
        else renderGraphics();
      });
    });
    updateVram();
    updateCmd();
  }

  function updatePresetHighlight() {
    const cur = Engine.matchPreset(game().graphics);
    $$("#presetRow .preset").forEach((b) => b.classList.toggle("active", b.dataset.preset === cur));
  }

  function updateVram() {
    const g = game();
    if (!g) return;
    const { total, parts } = Engine.estimateVram(g.graphics);
    const avail = availableVram();
    $("#vramEst").textContent = total.toLocaleString(I18N.lang);
    $("#vramAvail").textContent = avail ? avail.toLocaleString(I18N.lang) : "?";
    const ratio = avail ? total / avail : 0;
    const fill = $("#vramFill");
    fill.style.width = avail ? Math.min(100, ratio * 100) + "%" : "0%";
    fill.className = "meter-fill" + (ratio > 1 ? " bad" : ratio > 0.9 ? " warn" : "");
    const st = $("#vramStatus");
    st.textContent = !avail ? t("vram.unknown") : ratio > 1 ? t("vram.over") : ratio > 0.9 ? t("vram.tight") : t("vram.ok");
    st.style.color = !avail ? "var(--muted)" : ratio > 1 ? "var(--danger)" : ratio > 0.9 ? "var(--warn)" : "var(--ok)";
    $("#vramBreakdown").innerHTML = Object.entries(parts).filter(([, v]) => v > 0)
      .map(([k, v]) => `<span>${t("part." + k)}</span><b>${v.toLocaleString(I18N.lang)} MB</b>`).join("");
    $("#btnTrim").disabled = !avail;
  }

  function updateCmd() {
    const g = game();
    if (!g) return;
    const { args, env, wrapper } = Engine.buildLaunch(g, isWindows);
    const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
    const envLines = Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n");
    $("#cmdPreview").textContent = `${[...wrapper, g.exe, ...args].map(q).join(" ")}\n\n${envLines}`;
  }

  $("#btnTrim").addEventListener("click", () => {
    const g = game();
    const avail = availableVram();
    if (!g || !avail) return;
    const before = Engine.estimateVram(g.graphics).total;
    g.graphics = Engine.trimToFit(g.graphics, avail);
    const after = Engine.estimateVram(g.graphics).total;
    save();
    renderGraphics();
    toast(after < before ? `${t("vram.trimmed")}: ${before} → ${after} MB` : t("vram.fits"));
  });

  /* ================= BENCHMARK ================= */
  function renderBenchControls() {
    $("#aspectSeg").innerHTML = Engine.ASPECTS.map((a) =>
      `<button data-a="${a}" class="${S.bench.aspect === a ? "active" : ""}">${a === "all" ? t("bench.all") : a}</button>`).join("");
    $$("#aspectSeg button").forEach((b) => b.addEventListener("click", () => { S.bench.aspect = b.dataset.a; save(); renderBenchControls(); }));
    const list = Engine.RESOLUTIONS.filter((r) => S.bench.aspect === "all" || r.aspect === S.bench.aspect);
    if (!list.some((r) => `${r.w}x${r.h}` === S.bench.res)) S.bench.res = `${list[0].w}x${list[0].h}`;
    $("#benchRes").innerHTML = list.map((r) =>
      `<option value="${r.w}x${r.h}" ${`${r.w}x${r.h}` === S.bench.res ? "selected" : ""}>${r.label} · ${(r.w * r.h / 1e6).toFixed(1)} MP</option>`).join("");
    $("#benchLoad").value = S.bench.load;
    $("#benchDur").value = String(S.bench.seconds);
  }
  $("#benchRes").addEventListener("change", (e) => { S.bench.res = e.target.value; save(); });
  $("#benchLoad").addEventListener("change", (e) => { S.bench.load = e.target.value; save(); });
  $("#benchDur").addEventListener("change", (e) => { S.bench.seconds = Number(e.target.value); save(); });

  function renderBenchHistory() {
    const rows = S.benchHistory.slice(0, 12);
    $("#benchHistory").innerHTML = rows.length
      ? `<tr><th>${t("bench.date")}</th><th>${t("bench.resolution")}</th><th>${t("bench.load")}</th><th>${t("bench.avg")}</th><th>${t("bench.low")}</th><th>${t("bench.score")}</th></tr>` +
        rows.map((r) => `<tr><td>${new Date(r.date).toLocaleString(I18N.lang)}</td><td>${r.res}</td><td>${t("bench." + r.load)}</td>
          <td>${r.avg.toFixed(1)}</td><td>${r.low1.toFixed(1)}</td><td><b>${r.score.toLocaleString(I18N.lang)}</b></td></tr>`).join("")
      : `<tr><td class="muted">${t("bench.empty")}</td></tr>`;
  }

  $("#btnBench").addEventListener("click", async () => {
    if (Bench.isRunning()) { Bench.cancel(); return; }
    const [w, h] = S.bench.res.split("x").map(Number);
    const btn = $("#btnBench");
    btn.textContent = t("bench.stop");
    ["#rAvg", "#rLow", "#rScore"].forEach((s) => ($(s).textContent = "—"));
    try {
      const r = await Bench.run({
        canvas: $("#benchCanvas"), width: w, height: h, load: S.bench.load, seconds: S.bench.seconds,
        onProgress: (p, fps, warm) => {
          $("#benchProg").style.width = p * 100 + "%";
          $("#benchOverlay").textContent = `${w}×${h}  ${t("bench." + S.bench.load)}\n${warm ? t("bench.warmup") : fps.toFixed(1) + " FPS"}`;
        },
      });
      if (r) {
        $("#rAvg").textContent = r.avg.toFixed(1);
        $("#rLow").textContent = r.low1.toFixed(1);
        $("#rScore").textContent = r.score.toLocaleString(I18N.lang);
        S.benchHistory.unshift({ date: Date.now(), res: `${w}×${h}`, load: S.bench.load, ...r });
        S.benchHistory = S.benchHistory.slice(0, 50);
        save();
        renderBenchHistory();
      }
    } catch (e) {
      const reason = e?.message;
      toast(["hang", "lost", "hidden"].includes(reason) ? t("bench." + reason) : `${t("bench.error")}: ${reason || e}`, reason !== "hidden");
      logUi("warn", "benchmark: " + reason);
    } finally {
      btn.textContent = t("bench.start");
      $("#benchProg").style.width = "0";
    }
  });

  /* ================= SISTEM ================= */
  function renderSystem() {
    if (!sys) return;
    const tiles = [
      [t("system.os"), `${sys.os} ${sys.os_version}`],
      [t("system.cpu"), `${sys.cpu}<div class="muted" style="font-size:12px;font-weight:400">${sys.cpu_cores} ${t("system.cores")}</div>`],
      [t("system.ram"), `${(sys.ram_mb / 1024).toFixed(1)} GB`],
      [t("system.vram"), availableVram() ? `${(availableVram() / 1024).toFixed(1)} GB` : "?"],
    ];
    $("#sysGrid").innerHTML = tiles.map(([l, v]) => `<div class="sys-tile"><div class="lbl">${esc(l)}</div><div class="val">${v.includes("<div") ? v : esc(v)}</div></div>`).join("");
    $("#gpuList").innerHTML = sys.gpus.length
      ? sys.gpus.map((g) => `<div class="gpu-row"><div><b>${esc(g.name)}</b><div class="muted" style="font-size:12px">${esc(g.vendor)} · ${esc(g.source)}</div></div>
          <div><b>${g.vram_mb ? g.vram_mb.toLocaleString(I18N.lang) + " MB" : "?"}</b></div></div>`).join("")
      : `<p class="muted">${t("system.noGpu")}</p>`;
    $("#vramOverride").value = S.vramOverrideMb || "";
  }
  $("#vramOverride").addEventListener("change", (e) => {
    S.vramOverrideMb = Math.max(0, Number(e.target.value) || 0);
    save();
    renderSystem();
    updateGpuChip();
  });
  function updateGpuChip() {
    const g = sys?.gpus?.[0];
    $("#gpuChip").innerHTML = g ? `<b style="color:var(--text)">${esc(g.name)}</b><br>${availableVram() ? (availableVram() / 1024).toFixed(1) + " GB VRAM" : ""}` : "—";
  }

  /* ================= DIAGNOSTIC ================= */
  // coduri NTSTATUS frecvente cand un joc se inchide imediat
  const CRASH_CODES = {
    c0000135: "dll", c000007b: "arch", c0000142: "init", c0000005: "access", c0000409: "overrun", c0000374: "heap", c06d007e: "dll",
  };
  async function showDiagnosis(g, code) {
    const hex = code === null || code === undefined ? "" : (code >>> 0).toString(16).padStart(8, "0");
    const kind = CRASH_CODES[hex] || (code ? "other" : "manual");
    $("#diagTitle").textContent = kind === "manual" ? `${t("diag.button")}: ${g.name}` : tf("diag.title", { name: g.name });
    $("#diagReason").innerHTML = (kind !== "manual" ? `<b>${t("diag.reason." + kind)}</b><br><span class="muted">${t("diag.code")}: 0x${hex.toUpperCase()}</span>` : "");
    $("#diagList").innerHTML = `<p class="muted">${t("runtime.checking")}</p>`;
    $("#diagHint").textContent = "";
    $("#diagModal").hidden = false;
    logUi("warn", `joc inchis cu 0x${hex} (${kind}): ${g.exe}`);
    if (!isWindows && isTauri) { $("#diagList").innerHTML = ""; $("#diagHint").textContent = t("diag.linux"); return; }
    try {
      const d = await invoke("diagnose_exe", { exe: g.exe, workingDir: g.workingDir || null });
      if (!d.missing.length) {
        $("#diagList").innerHTML = `<div class="rt-row"><div class="rt-dot ok">✓</div><div><div class="rt-name">${t("diag.allFound")}</div>
          <div class="rt-detail">${tf("diag.checked", { n: d.imports, arch: d.arch })}</div></div><div></div></div>`;
        $("#diagHint").textContent = t("diag.hint." + (kind === "arch" ? "arch" : kind === "dll" ? "dllDeep" : "generic"));
        return;
      }
      if (d.xboxConsole) {
        $("#diagReason").innerHTML = `<b>${t("diag.xbox.title")}</b><br><span class="muted">${t("diag.code")}: 0x${hex.toUpperCase() || "—"}</span>`;
      }
      $("#diagList").innerHTML = d.missing.map((m) => `<div class="rt-row">
          <div class="rt-dot bad">!</div>
          <div><div class="rt-name">${esc(m.dll)}</div><div class="rt-detail">${m.component === "Xbox Series X|S" ? t("diag.xbox.dll") : m.component ? esc(m.component) : t("diag.gameFile")}</div></div>
          <div>${m.url ? `<button class="btn btn-small btn-play" data-url="${esc(m.url)}">${t("runtime.install")}</button>` : ""}</div>
        </div>`).join("");
      $$("#diagList [data-url]").forEach((b) => b.addEventListener("click", () => invoke("open_url", { url: b.dataset.url }).catch((e) => toast(String(e), true))));
      $("#diagHint").textContent = d.xboxConsole ? t("diag.xbox.hint")
        : d.missing.some((m) => !m.component) ? t("diag.hint.gameFile") : t("diag.hint.install");
    } catch (e) {
      $("#diagList").innerHTML = "";
      $("#diagHint").textContent = String(e);
    }
  }
  $("#btnDiag").addEventListener("click", () => game() && showDiagnosis(game(), null));
  $("#btnDiagClose").addEventListener("click", () => ($("#diagModal").hidden = true));
  $("#btnDiagRuntime").addEventListener("click", () => { $("#diagModal").hidden = true; showPage("runtime"); });
  $("#btnDiagLog").addEventListener("click", () => invoke("open_log_dir").catch((e) => toast(String(e), true)));

  /* ================= SALVARI ================= */
  async function openSaves() {
    const g = game();
    if (!g) return;
    $("#savesModal").hidden = false;
    $("#savesPath").textContent = g.savesDir ? g.savesDir : t("saves.noFolder");
    $("#btnBackupNow").disabled = !g.savesDir;
    await renderBackups();
  }
  async function renderBackups() {
    const g = game();
    const list = await invoke("list_backups", { gameId: g.id }).catch((e) => (toast(String(e), true), []));
    const lbl = (l) => (l === "auto" ? t("saves.labelAuto") : l === "inainte" ? t("saves.labelBefore") : t("saves.labelManual"));
    $("#backupList").innerHTML = list.length
      ? `<tr><th>${t("bench.date")}</th><th>${t("saves.type")}</th><th>${t("saves.size")}</th><th></th></tr>` +
        list.map((b) => `<tr><td>${new Date(b.date * 1000).toLocaleString(I18N.lang)}</td><td>${lbl(b.label)}</td>
          <td>${fmtSize(b.sizeBytes)} · ${b.files}</td>
          <td style="text-align:right;white-space:nowrap"><button class="link-btn" data-restore="${b.id}">↺ ${t("saves.restore")}</button>
          <button class="link-btn" data-del="${b.id}" style="color:var(--danger)">✕</button></td></tr>`).join("")
      : `<tr><td class="muted">${t("saves.none")}</td></tr>`;
    $$("#backupList [data-restore]").forEach((b) => b.addEventListener("click", async () => {
      if (!g.savesDir) return toast(t("saves.noFolder"), true);
      if (!confirm(t("saves.restoreConfirm"))) return;
      try {
        await invoke("restore_backup", { gameId: g.id, backupId: b.dataset.restore, savesDir: g.savesDir });
        toast(t("saves.restored"));
        renderBackups();
      } catch (e) { toast(String(e), true); }
    }));
    $$("#backupList [data-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("saves.deleteConfirm"))) return;
      await invoke("delete_backup", { gameId: g.id, backupId: b.dataset.del }).catch((e) => toast(String(e), true));
      renderBackups();
    }));
  }
  $("#btnSaves").addEventListener("click", openSaves);
  $("#btnSavesClose").addEventListener("click", () => ($("#savesModal").hidden = true));
  $("#savesModal").addEventListener("click", (e) => { if (e.target.id === "savesModal") $("#savesModal").hidden = true; });
  $("#btnBackupNow").addEventListener("click", async () => {
    const g = game();
    try {
      const b = await invoke("backup_saves", { gameId: g.id, savesDir: g.savesDir, label: null });
      toast(`${t("saves.done")}: ${b.files} · ${fmtSize(b.sizeBytes)}`);
      renderBackups();
    } catch (e) { toast(String(e), true); }
  });
  $("#btnSavesFolder").addEventListener("click", async () => {
    const dir = await invoke("backups_dir", { gameId: game().id }).catch(() => null);
    if (dir) invoke("open_folder", { path: dir }).catch((e) => toast(String(e), true));
  });

  /* ================= RUNTIME ================= */
  let runtimeCache = null;
  async function renderRuntime(force = false) {
    if (!runtimeCache || force) {
      $("#runtimeList").innerHTML = `<p class="muted">${t("runtime.checking")}</p>`;
      runtimeCache = await invoke("runtime_status").catch((e) => (toast(String(e), true), []));
    }
    const items = runtimeCache;
    $("#runtimeList").innerHTML = items.map((c) => {
      const st = c.installed === true ? "ok" : c.installed === false ? "bad" : "unk";
      return `<div class="rt-row">
        <div class="rt-dot ${st}">${st === "ok" ? "✓" : st === "bad" ? "!" : "?"}</div>
        <div><div class="rt-name">${esc(I18N.LANGS[I18N.lang]?.["rt." + c.id] ?? I18N.LANGS.en["rt." + c.id] ?? c.name)}</div>
          <div class="rt-detail">${st === "ok" ? t("runtime.ok") : st === "bad" ? t("runtime.missing") : t("runtime.unknown")}${c.detail ? " · " + esc(c.detail) : ""}</div></div>
        <div>${c.url && st !== "ok" ? `<button class="btn btn-small btn-play" data-url="${esc(c.url)}">${t("runtime.install")}</button>`
          : c.url ? `<button class="link-btn small" data-url="${esc(c.url)}">${t("runtime.site")}</button>` : ""}</div>
      </div>`;
    }).join("") || `<p class="muted">—</p>`;
    $$("#runtimeList [data-url]").forEach((b) => b.addEventListener("click", () =>
      invoke("open_url", { url: b.dataset.url }).catch((e) => toast(String(e), true))));
  }
  $("#btnRuntimeRefresh").addEventListener("click", () => renderRuntime(true));

  /* ================= ACTUALIZARI ================= */
  async function checkUpdate(manual) {
    $("#updateStatus").textContent = t("update.checking");
    try {
      update = await invoke("check_update");
      $("#updatePill").hidden = !update.newer;
      $("#updatePill").textContent = "⬆ " + tf("update.available", { v: update.latest });
      $("#updateStatus").textContent = update.newer ? tf("update.available", { v: update.latest }) : tf("update.latest", { v: meta.version });
      if (update.newer && (manual || S.skippedVersion !== update.latest)) openUpdate();
      else if (manual) toast(tf("update.latest", { v: meta.version }));
    } catch (e) {
      $("#updateStatus").textContent = "";
      if (manual) toast(`${t("update.error")}: ${e}`, true);
      logUi("warn", "check_update: " + e);
    }
  }
  function openUpdate() {
    if (!update) return;
    $("#updateTitle").textContent = tf("update.available", { v: update.latest });
    $("#updateNotes").textContent = update.notes || "—";
    $("#updateProgWrap").hidden = true;
    $("#btnUpdateInstall").disabled = !update.assetUrl;
    $("#updateHint").textContent = !update.assetUrl ? t("update.noAsset") : update.sha256 ? t("update.verified") : t("update.noHash");
    $("#updateModal").hidden = false;
  }
  $("#updatePill").addEventListener("click", openUpdate);
  $("#btnCheckUpdate").addEventListener("click", () => checkUpdate(true));
  $("#btnCheckUpdate2").addEventListener("click", () => checkUpdate(true));
  $("#btnUpdateLater").addEventListener("click", () => {
    S.skippedVersion = update?.latest; save();
    $("#updateModal").hidden = true;
  });
  $("#btnUpdatePage").addEventListener("click", () => {
    const url = update?.page || `https://github.com/${meta.repo}/releases`;
    invoke("open_url", { url }).catch((e) => toast(String(e), true));
  });
  $("#btnGithub").addEventListener("click", () =>
    invoke("open_url", { url: `https://github.com/${meta.repo}` }).catch((e) => toast(String(e), true)));
  $("#btnUpdateInstall").addEventListener("click", async () => {
    if (!update?.assetUrl) return;
    if (!update.sha256 && !confirm(t("update.noHash") + "\n\n" + t("update.continue"))) return;
    $("#btnUpdateInstall").disabled = true;
    $("#updateProgWrap").hidden = false;
    $("#updateHint").textContent = t("update.downloading");
    await flushSave();
    try {
      await invoke("install_update", { url: update.assetUrl, name: update.assetName, sha256: update.sha256 });
    } catch (e) {
      toast(String(e), true);
      $("#btnUpdateInstall").disabled = false;
      $("#updateHint").textContent = String(e);
    }
  });
  if (isTauri) window.__TAURI__.event.listen("update-progress", ({ payload }) => {
    const pct = payload.total ? (payload.done / payload.total) * 100 : 0;
    $("#updateProg").style.width = pct + "%";
    $("#updateHint").textContent = `${t("update.downloading")} ${fmtSize(payload.done)}${payload.total ? " / " + fmtSize(payload.total) : ""}`;
  });

  /* ================= SETARI ================= */
  function renderSettings() {
    $("#themeGrid").innerHTML = Object.entries(THEMES).map(([id, [bg, a, b]]) => `
      <button class="theme-sw ${S.theme === id ? "active" : ""}" data-theme="${id}">
        <div class="sw" style="background: linear-gradient(135deg, ${bg} 45%, ${a} 46%, ${b})"></div>
        <div class="nm">${id[0].toUpperCase() + id.slice(1)}</div>
      </button>`).join("");
    $$("#themeGrid .theme-sw").forEach((b) => b.addEventListener("click", () => { S.theme = b.dataset.theme; applyTheme(); save(); renderSettings(); }));
    $("#langSelect").innerHTML = Object.entries(I18N.LANGS).map(([c, d]) => `<option value="${c}" ${S.lang === c ? "selected" : ""}>${d._name}</option>`).join("");
    $("#minimizeOnPlay").checked = S.minimizeOnPlay;
    $("#autoUpdate").checked = S.autoUpdate;
  }
  function applyTheme() { document.documentElement.dataset.theme = S.theme; }
  $("#langSelect").addEventListener("change", (e) => { S.lang = e.target.value; save(); renderAll(); });
  $("#minimizeOnPlay").addEventListener("change", (e) => { S.minimizeOnPlay = e.target.checked; save(); });
  $("#autoUpdate").addEventListener("change", (e) => { S.autoUpdate = e.target.checked; save(); });
  $("#btnLogs").addEventListener("click", () => invoke("open_log_dir").catch((e) => toast(String(e), true)));

  /* ================= PORNIRE ================= */
  function renderAll() {
    I18N.setLang(S.lang);
    applyTheme();
    renderLibrary();
    renderBenchControls();
    renderBenchHistory();
    renderSettings();
    updateGpuChip();
    if ($("#page-graphics").classList.contains("active")) renderGraphics();
    if ($("#page-system").classList.contains("active")) renderSystem();
  }

  (async function init() {
    try {
      const { settings: saved, recovered } = await invoke("load_settings");
      if (recovered) setTimeout(() => toast(t(recovered === "backup" ? "toast.recovered" : "toast.reset"), recovered !== "backup"), 600);
      if (saved && typeof saved === "object") S = { ...defaults(), ...saved, bench: { ...defaults().bench, ...(saved.bench || {}) } };
      // completam setarile grafice lipsa (ex. dupa o actualizare cu setari noi)
      S.games.forEach((g) => (g.graphics = { ...Engine.base, ...g.graphics }));
    } catch (e) {
      toast(String(e), true);
    }
    meta = await invoke("app_meta").catch(() => meta);
    $("#appVersion").textContent = "v" + meta.version;
    if (S.sysCache) sys = S.sysCache;
    (await invoke("running_games").catch(() => [])).forEach((id) => running.add(id));
    renderAll();
    checkPaths();
    // pornit dintr-o scurtatura de pe Desktop?
    const pending = await invoke("take_pending_launch").catch(() => null);
    if (pending) launchById(pending);
    if (S.autoUpdate) setTimeout(() => checkUpdate(false), 2500);
    // daca utilizatorul muta sau reinstaleaza un joc cat launcher-ul e deschis
    let lastCheck = 0;
    window.addEventListener("focus", () => { if (Date.now() - lastCheck > 5000) { lastCheck = Date.now(); checkPaths(); } });
    invoke("system_info").then((info) => {
      sys = info;
      S.sysCache = info;
      save();
      updateGpuChip(); renderSystem(); updateVram();
    }).catch((e) => logUi("warn", "system_info: " + e));

    if (isTauri) {
      // nu pierdem ultimele modificari daca fereastra se inchide imediat dupa ele
      window.__TAURI__.window.getCurrentWindow().onCloseRequested(async () => {
        if (Bench.isRunning()) Bench.cancel();
        await flushSave();
      });
    }
  })();
})();
