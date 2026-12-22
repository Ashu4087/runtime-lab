# Runtime Lab 🔬

JavaScript runtime ke andar **actually** kya hota hai, ye yahan khud chala ke, step-by-step dekho, inspect karo aur debug karo.

| Section | Modules | Kaise chalta hai |
|---|---|---|
| 🌐 **Browser JS Runtime** | Execution Context & Memory · Event Loop Core · Rendering Pipeline · V8 Engine Internals | Ek step-able JS interpreter + simulated browser host (Web APIs, queues, rendering). V8 page mein **real V8** (tumhare Node) ka bytecode aur opt/deopt trace bhi dikhta hai |
| 🟩 **Node.js Runtime** | Event Loop Phases · libuv Thread Pool · HTTP Request Lifecycle · Streams, Modules & Workers | Tumhara code **asli Node.js child process** mein chalta hai, tracer record karta hai, phir UI usko replay karta hai |
| ⚛️ **React.js Internals** | Render & Reconciliation · Hooks Internals · Re-render Debugging · Concurrent & Scheduler | Instrumented **mini-React** (React ke real Fiber architecture pe based) jo har internal step record karta hai |

## Chalana kaise hai (Windows / macOS / Linux)

Sirf **Node.js 18+** chahiye ([nodejs.org](https://nodejs.org)). `npm install` ki zarurat nahi, koi dependency hi nahi hai.

```bash
git clone https://github.com/Ashu4087/runtime-lab.git
cd runtime-lab
node server.js
```

Browser apne aap khul jayega → `http://127.0.0.1:4747/`. Na khule toh terminal mein jo link dikhe, use open karo.

- Bina browser khole chalana ho: `node server.js --no-open`
- Port change karna ho: `PORT=5000 node server.js` (Windows PowerShell: `$env:PORT=5000; node server.js`)
- Double-click se chalana ho: Windows pe `start-windows.cmd`, macOS pe `start-mac.command`, Linux pe `./start-linux.sh`
- Band karna ho: terminal mein `Ctrl + C`

## Use kaise karein

1. Left sidebar se module chuno. Har page pe upar **📘 Samjho** (theory) section hai, wahan se shuru karo.
2. **Preset** chuno ya editor mein apna code likho → **Run** (`Ctrl/Cmd + Enter`).
3. Ab time-travel karo: `→` / `←` se ek step aage/peeche, `Space` se play/pause, slider se kahin bhi jump.
4. **Debug**: editor ke gutter (line numbers) pe click karke breakpoint lagao → ⏩ se next breakpoint tak jao.
5. **Inspect**: stack frame, heap object, queue item, fiber, kisi pe bhi click karo, details dikhengi.
6. **Layout apne hisaab se**:
   - Code aur visualizer ke beech ka divider (⋮) **drag** karke size badlo. Double-click karne se reset hota hai, aur size yaad rehta hai.
   - Topbar mein **⇆ Side-by-side / ⇅ Stacked** se layout badlo. Stacked mein code upar aur visualizer neeche, dono full width.
   - **⛶ Code** / **⛶ Visualizer** se wo section poori screen pe khulta hai. Kisi bhi panel ke header pe hover karke uske **⛶** se sirf wo panel full screen hota hai. Neeche mini player bar se (ya `←` `→` `Space` se) stepping chalti rehti hai, aur `Esc` se wapas aate ho.
   - ☰ se sidebar chhupao, taaki aur jagah mile.
7. **Sawaal?** Upar **💬 Ask Claude** dabao. Current code + step + state copy ho jayega. Use Claude Code (terminal) mein paste karke apna sawaal poochho.

## Safety

Node modules tumhara code real Node process mein chalate hain, isliye server:
- sirf `127.0.0.1` pe sunta hai (network se reachable nahi),
- har API call pe ek random per-launch token check karta hai (dusri websites tumhare local server ko call nahi kar sakti),
- child processes pe timeout aur output limits lagata hai.

## Project structure

```
server.js              zero-dependency server (static files + /api routes)
server/routes/         API routes (auto-loaded)
server/node-lab/       Node runner + tracer (real execution)
public/                UI (plain ES modules, no build step)
  shared/              UI kit: editor, step player, panels, styles
  modules/browser/     Browser JS runtime (interpreter + simulated host)
  modules/node/        Node.js runtime (replays real traces)
  modules/react/       mini-React engine + visualizers
  vendor/              acorn JS parser (MIT)
tests/                 engine tests →  npm test
docs/ARCHITECTURE.md   naya module kaise add karein
```
