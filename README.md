# EcM Launcher

Launcher universal pentru jocuri, pentru Windows și Linux. Construit cu Tauri 2 (Rust + interfață web), deci e mic și rapid.

## Ce face

- **Bibliotecă de jocuri**: adaugi orice `.exe` (sau binar pe Linux) și vezi timpul jucat, ultima pornire și numărul de porniri.
- **6 preseturi grafice**: Max FPS, Performanță, Echilibrat, Calitate, Ultra, Handheld (Steam Deck / ROG Ally), plus control manual pe 14 setări.
- **Limită FPS** de la 30 la 240 sau nelimitat.
- **Estimator VRAM** care detectează placa video, arată cât consumă fiecare setare și are buton **„Ajustează să încapă”**.
- **Benchmark GPU** sintetic, cu 24 de rezoluții, filtru de format (16:9, 16:10, 21:9, 32:9, 4:3, 5:4), 3 niveluri de încărcare, FPS mediu, 1% low, scor și istoric.
- **6 teme** (Midnight, Ember, Forest, Neon, Arctic, Mono) și **6 limbi** (română, engleză, spaniolă, franceză, germană, italiană).
- **Profiluri de consolă**: Series S, Series X, PS5 Pro, care imită setările versiunilor de consolă.
- **Scurtătură pe Desktop** care pornește jocul direct, cu setările din launcher (`EcM Launcher.exe --launch <id>`).
- **Runtime**: verifică Visual C++, DirectX, .NET și WebView2 pe Windows, respectiv Wine, Vulkan, GameMode și MangoHud pe Linux. Are link de descărcare pentru ce lipsește.
- **Salvări**: backup manual sau automat înainte de fiecare pornire, restaurare cu un click și păstrarea ultimelor 15 copii. Înainte de restaurare se face automat un backup al stării curente.
- **Actualizare automată** din Releases-ul acestui repository. Installerul descărcat e verificat cu SHA256 înainte de rulare.

## Publicarea unei versiuni noi

1. Schimbă versiunea în `src-tauri/tauri.conf.json` și `src-tauri/Cargo.toml`.
2. Creează un tag nou, de exemplu `v0.3.0` (din Releases → Create a new release, sau cu `git tag v0.3.0 && git push --tags`).
3. Workflow-ul construiește installerele, le pune în release și adaugă `SHA256SUMS.txt`. Launcher-ele deja instalate văd automat versiunea nouă.

## Stabilitate

- **O singură instanță.** Dacă deschizi launcher-ul a doua oară, fereastra existentă vine în față, ca setările să nu fie scrise din două locuri.
- **Setări protejate.** Scrierea e atomică, iar la fiecare salvare se păstrează o copie de rezervă (`settings.bak.json`). Dacă fișierul se strică, de exemplu la o pană de curent, launcher-ul revine singur la ultima copie bună. Modificările se salvează și când închizi fereastra.
- **Jocuri mutate sau șterse.** Sunt marcate cu „Lipsește” și butonul JOACĂ se dezactivează, în loc să apară o eroare la pornire.
- **Buton „Oprește”** pentru jocurile blocate. Închide tot arborele de procese, inclusiv wine/Proton pe Linux.
- **Jocuri care cer administrator** (Windows): sunt pornite automat cu UAC.
- **Mesaje clare** când un .exe nu are wrapper pe Linux, când folderul de lucru nu există sau când folderul jocului e protejat la scriere.
- **Detectare GPU sigură.** Comenzile de detectare au limită de timp, iar pe Windows apar doar plăcile montate efectiv, nu și cele vechi rămase în registry.
- **Benchmark sigur.** Cadrele se desenează în benzi. Testul se oprește singur dacă un cadru ar depăși 2 secunde (limita după care Windows resetează driverul), dacă driverul pierde contextul grafic sau dacă ascunzi fereastra.
- **Jurnal** în folderul de log al aplicației, deschis din Setări → Diagnostic. Are maximum 1 MB, cu rotație automată.
- **Installerul de Windows** include instalatorul WebView2, deci merge și pe sisteme unde acesta lipsește.

## Cum ajung setările în joc

Un launcher universal nu poate schimba direct grafica din orice joc, așa că EcM le transmite pe trei căi:

1. **Argumente în linia de comandă** generate automat pentru Unity, Unreal și Source, sau dintr-un șablon propriu cu variabile ca `{width}`, `{height}`, `{fps}`, `{vsync01}`, `{fullscreen01}`, `{preset}`.
2. **Variabile de mediu**: `ECM_WIDTH`, `ECM_HEIGHT`, `ECM_FPS_CAP`, `ECM_PRESET` etc. Pe Linux se setează și `DXVK_FRAME_RATE` / `VKD3D_FRAME_RATE`, deci limita de FPS funcționează în jocurile rulate prin Wine/Proton.
3. **Fișierul `ecm-graphics.json`** (opțional), scris lângă executabil la fiecare pornire, pentru jocurile sau modurile tale care îl pot citi.

Comanda exactă se vede în pagina Grafică, la „Comanda de pornire”.

## Compilare

Ai nevoie de:
- [Rust](https://rustup.rs) (stable)
- [Node.js](https://nodejs.org) 18+
- Windows: WebView2 (preinstalat pe Windows 10/11) și „Desktop development with C++” din Visual Studio Build Tools
- Linux: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev`

```bash
npm install
npm run dev      # pornește aplicația în mod dezvoltare
npm run build    # creează installerele
```

Installerele apar în `src-tauri/target/release/bundle/`:
- Windows: `nsis/EcM Launcher_0.1.0_x64-setup.exe` și `msi/…msi`
- Linux: `appimage/…AppImage` și `deb/…deb`

### Build automat pe GitHub

Urcă proiectul pe GitHub și creează un tag:

```bash
git tag v0.1.0 && git push --tags
```

Workflow-ul din `.github/workflows/release.yml` construiește versiunile de Windows și Linux și le pune într-un release (ciornă).

## Structură

```
src/                 interfața (HTML/CSS/JS, fără bundler)
  index.html
  styles.css         teme
  i18n.js            traduceri
  engine.js          preseturi, estimare VRAM, argumente
  bench.js           benchmark WebGL2
  app.js             interfața și legătura cu backend-ul
src-tauri/           backend Rust
  src/lib.rs         comenzi: pornire joc, setări, alegere fișier
  src/gpu.rs         detectare placă video și VRAM
```

Setările se salvează în folderul de configurare al aplicației (`%APPDATA%\build.ecm.launcher\settings.json` pe Windows, `~/.config/build.ecm.launcher/` pe Linux).

Ca să testezi doar interfața, poți deschide `src/index.html` în browser: merge cu date de test.

## Note

- Estimarea VRAM e orientativă. E calculată din rezoluție și setări, iar consumul real diferă de la joc la joc.
- Benchmark-ul măsoară placa video printr-o scenă proprie, nu printr-un joc anume. E util pentru comparații între rezoluții și între calculatoare.
