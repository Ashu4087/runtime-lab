# Runtime Lab 🔬

See what **really** happens inside a JavaScript runtime. Run code yourself, step through it, inspect the state and debug it.

| Section | Modules | How it works |
|---|---|---|
| 🌐 **Browser JS Runtime** | Execution Context & Memory · Event Loop Core · Rendering Pipeline · V8 Engine Internals | A step-by-step JS interpreter with a simulated browser (Web APIs, queues, rendering). The V8 page also shows **real V8** bytecode and optimization traces from your local Node. |
| 🟩 **Node.js Runtime** | Event Loop Phases · libuv Thread Pool · HTTP Request Lifecycle · Streams, Modules & Workers | Your code runs in a **real Node.js child process**. A tracer records what happens, and the UI replays it step by step. |
| ⚛️ **React.js Internals** | Render & Reconciliation · Hooks Internals · Re-render Debugging · Concurrent & Scheduler | An instrumented **mini-React**, built on React's real Fiber architecture, records every internal step. |

The whole app is available in **English** and **Hinglish**. Switch with the **EN / HI** button in the top bar.

## Run it (Windows / macOS / Linux)

You only need **Node.js 18 or newer** ([nodejs.org](https://nodejs.org)). There is nothing to install: the project has no dependencies.

```bash
git clone https://github.com/Ashu4087/runtime-lab.git
cd runtime-lab
node server.js
```

Your browser opens `http://127.0.0.1:4747/` automatically. If it doesn't, open the link printed in the terminal.

- Start without opening a browser: `node server.js --no-open`
- Use another port: `PORT=5000 node server.js` (Windows PowerShell: `$env:PORT=5000; node server.js`)
- Start with a double-click: `start-windows.cmd` on Windows, `start-mac.command` on macOS, `./start-linux.sh` on Linux
- Stop it: press `Ctrl + C` in the terminal

## How to use it

1. Pick a module in the left sidebar. Each page starts with a **📘 Theory** section. Read it first.
2. Choose a **preset** or write your own code in the editor, then press **Run** (`Ctrl/Cmd + Enter`).
3. Time-travel through the run: `→` / `←` moves one step, `Space` plays or pauses, and the slider jumps anywhere.
4. **Debug**: click the gutter (line numbers) to set a breakpoint, then ⏩ runs to the next one.
5. **Inspect**: click a stack frame, heap object, queue item or fiber to see its details.
6. **Change the layout**:
   - Drag the divider (⋮) between code and visualizer to resize them. Double-click resets it. The size is remembered.
   - Use **⇆ Side-by-side / ⇅ Stacked** in the top bar. Stacked puts the code on top and the visualizer below, both full width.
   - **⛶ Code** / **⛶ Visualizer** opens that section full screen. Hover any panel header and click its **⛶** to open just that panel. A mini player bar (or `←` `→` `Space`) keeps stepping working, and `Esc` takes you back.
   - Hide the sidebar with ☰ for more space.
7. **Language**: **EN / HI** switches between English and Hinglish. Your code and current step are kept. You can also add `?lang=hi` to the URL.
8. **Questions?** Press **💬 Ask Claude** in the top bar. It copies the current code, step and state. Paste it into Claude Code and ask your question.

## Safety

The Node modules run your code in a real Node process, so the server:
- listens on `127.0.0.1` only (it can't be reached from your network),
- checks a random per-launch token on every API call (other websites can't call your local server),
- puts timeouts and output limits on child processes.

## Project structure

```
server.js              zero-dependency server (static files + /api routes)
server/routes/         API routes (loaded automatically)
server/node-lab/       Node runner + tracer (real execution)
server/v8-lab/         real V8 bytecode / optimization traces
public/                UI (plain ES modules, no build step)
  shared/              UI kit: editor, step player, panels, styles, i18n (English / Hinglish)
  modules/browser/     Browser JS runtime (interpreter + simulated host)
  modules/node/        Node.js runtime (replays real traces)
  modules/react/       mini-React engine + visualizers
  vendor/              acorn JS parser (MIT)
tests/                 engine tests: npm test
docs/ARCHITECTURE.md   how to add a module
```

## License

MIT
