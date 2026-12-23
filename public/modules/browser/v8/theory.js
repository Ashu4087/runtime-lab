// Runtime Lab — V8 module theory (trusted HTML written by us). English + Hinglish (resolved by page()).
import { bi } from '../../../shared/i18n.js';

const EN = `
<h4>1 · Big picture — how your code becomes machine code</h4>
<p>V8 is a <b>JIT (just-in-time) engine</b>: to start running code quickly it first <b>interprets</b> it, and the parts that are
<b>hot</b> (run again and again) get compiled step by step into more and more optimized machine code. Optimization is
<b>speculative</b> — "the types/shapes seen so far will keep coming" — and when that turns out wrong, V8 does a <b>deopt</b>.</p>
<pre>
 Source text (UTF-16)
    │  Scanner: characters → tokens  (keyword, name, num, string, punctuator…)
    ▼
 Parser ──► AST              ← top level: full parse.  Inner functions: only PRE-PARSED (lazy)
    │                          (syntax check + scope info; AST/bytecode are built on the first CALL)
    ▼
 Ignition (BytecodeGenerator) ──► bytecode + constant pool + feedback slot layout
    │   interpreter: register machine + one ACCUMULATOR
    │   fills the FEEDBACK VECTOR while running (inline caches: shapes, types, call targets)
    ▼
 Sparkplug ──────────► Maglev ──────────────► TurboFan
 (baseline: bytecode    (mid-tier: SSA graph,    (top tier: sea-of-nodes, inlining,
  → machine code,        feedback-based,          escape analysis, type specialization,
  NO optimization)       fast compile)            slow compile, fastest code)
    ▲                                                   │
    └──────────── DEOPT (an assumption broke) ◄─────────┘   → back to an interpreter frame, feedback updated, re-optimized later
</pre>
<p><b>In this lab:</b> write code in the editor on the left → <b>Run</b>. <b>Parse</b> tab = scanner tokens + AST (built in the browser with acorn).
<b>Real V8</b> tab = the <i>real</i> V8 output of your local Node (<code>--print-bytecode</code>, <code>--trace-opt</code>, <code>--trace-deopt</code>,
<code>%DebugPrint</code>…). <b>Explained model</b> tab = a simplified simulation that shows step by step how Maps, ICs and tiers change.</p>

<h4>2 · Scanner (tokenizer)</h4>
<p>The scanner breaks the source characters into <b>tokens</b>: <code>function</code> (keyword), <code>add</code> (identifier/name),
<code>(</code> (punctuator), <code>42</code> (number), <code>'hi'</code> (string)… Whitespace and comments are skipped (but line breaks are
remembered for ASI). Identifier and string constants are <b>internalized</b> (a single copy, so equality is a pointer compare).</p>

<h4>3 · Parser, AST and lazy parsing (pre-parser)</h4>
<ul>
<li><b>AST</b> = the code as a tree: <code>FunctionDeclaration → BlockStatement → ReturnStatement → BinaryExpression(+)</code>.</li>
<li><b>Lazy parsing:</b> on page load most functions are never called. So V8 only <b>pre-parses</b> inner functions
(syntax errors + which variables are captured from outside) and builds no AST/bytecode for them. The first call does the <b>full parse →
bytecode</b> ("lazy compile"). That is why preset 9 prints no bytecode for <code>neverCalled</code>.</li>
<li><b>Eager heuristics:</b> <code>(function …)</code> — a parenthesized function expression (the IIFE pattern) is compiled <b>eagerly</b> by V8
(PIFE heuristic: "this will be called right away"), so it does not have to be parsed twice. In preset 9 <code>alsoNeverCalled</code> is never called,
yet its bytecode is printed — we verified this on Node 22.</li>
<li><b>Scope analysis:</b> a variable captured by a closure goes into a <b>context</b> (on the heap); the others live in <b>registers</b>.</li>
</ul>

<h4>4 · Ignition bytecode — register machine + accumulator</h4>
<pre>
function add(a, b) { return a + b; }
   23 S> Ldar a1          ; accumulator = b          (a0 = first param, a1 = second)
   32 E> Add a0, [0]      ; accumulator = a + acc;   [0] = FEEDBACK SLOT (types get recorded)
   36 S> Return           ; return the accumulator
</pre>
<ul>
<li><b>Accumulator</b>: the implicit input/output of most instructions (this keeps bytecode small).</li>
<li><b>Registers</b> <code>r0, r1…</code> = locals/temporaries (in the stack frame), <code>a0, a1…</code> = arguments, <code>&lt;this&gt;</code>, <code>&lt;context&gt;</code>.</li>
<li><code>[n]</code> = an index: a <b>constant pool</b> entry (names, strings, inner function info), a <b>feedback slot</b> or an immediate — depending on the opcode.</li>
<li><code>23 S&gt;</code> / <code>32 E&gt;</code> = <b>source position</b> (character offset) — <b>S</b>tatement or <b>E</b>xpression. In the lab, click a row → the source is highlighted.</li>
<li><b>Handler table</b>: a try/catch range → catch handler offset. <b>JumpLoop</b> = the loop back-edge (where OSR / interrupt checks happen).</li>
</ul>

<h4>5 · Feedback vector &amp; inline caches (ICs)</h4>
<p>Every property access, operator and call has a <b>feedback slot</b>. V8 allocates the vector <b>lazily</b>
(<code>--invocation-count-for-feedback-allocation=8</code>: after ~8 calls) — nothing is recorded before that.</p>
<table class="data-table">
<thead><tr><th>IC state</th><th>Meaning</th><th>Speed</th></tr></thead>
<tbody>
<tr><td>uninitialized</td><td>the site has not run yet (or there is no feedback vector)</td><td>—</td></tr>
<tr><td><b>monomorphic</b></td><td>only <b>1 Map</b> seen → one map compare + a fixed-offset load</td><td>🚀 fastest</td></tr>
<tr><td>polymorphic</td><td><b>2–4 Maps</b> → check a short list</td><td>🙂 okay</td></tr>
<tr><td>megamorphic</td><td>&gt;4 Maps → global stub cache (hash lookup), no specialization</td><td>🐢 slow</td></tr>
</tbody></table>
<p>Operator feedback is a <b>lattice</b> that only moves up:
<code>None → SignedSmall (Smi) → Number (double) → NumberOrOddball → Any</code> (and <code>String</code> only when both sides are strings).</p>

<h4>6 · Hidden classes (V8 calls them "Maps")</h4>
<p>The first word of every object is a <b>Map pointer</b>. The Map describes which properties exist, in which <b>order</b>, at which
<b>offset</b> (field index), in-object or out-of-object, the elements kind and the prototype. The values live in the object, the layout lives in the Map.</p>
<pre>
 {}  ── Object root Map M1 (4 in-object slots reserved)
          │ +x
          ▼
         M2 {x}            ← back pointer M2 → M1
          │ +y
          ▼
         M3 {x, y}  ◄── a = {}; a.x=1; a.y=2     and   b = {}; b.x=5; b.y=6   → SAME Map
          │ +z
          ▼
         M4 {x, y, z}

 {y, x} has a different order → a different branch of the transition tree → a DIFFERENT Map (a different shape for the IC!)
</pre>
<ul>
<li><b>Same properties + same order + same "root"</b> = same Map. The root of an object literal <code>{x, y}</code> is a "literal map (2 slots)",
the root of <code>{}</code> is the Object initial map, the root of <code>new Point()</code> is <code>Point</code>'s initial map — so <code>{x:1,y:2}</code> and
<code>{}</code>+<code>.x</code>+<code>.y</code> are <i>different</i> Maps (verify with <code>%HaveSameMap</code> in the Real tab).</li>
<li><b>In-object vs backing store:</b> once the root's reserved slots are full, new properties go into the <code>properties[]</code> array (one extra hop).
For constructors V8 does <b>slack tracking</b>: the initial map gets (counted <code>this.x =</code> + 8) slots, and after 7 constructions the
unused ones are removed (Real tab: <code>Map[104]</code> = 10 slots for <code>Point</code>).</li>
<li><b>Dictionary (slow) mode:</b> <code>delete</code> (on Node 22/24 even for the last property — we tested it; in Node 18's V8 10.2 deleting the last-added
property rolled the map back), lots of dynamic keys, etc. → the properties live in a hash table; the fast path of shape-based ICs is gone.</li>
<li><b>Field representation</b> (Smi / Double / HeapObject / Tagged) is stored in the Map too; if the type changes, the Map can be <i>deprecated</i> and replaced
(the model ignores this — simplified).</li>
</ul>

<h4>7 · Elements kinds (arrays)</h4>
<pre>
 PACKED_SMI_ELEMENTS ──► PACKED_DOUBLE_ELEMENTS ──► PACKED_ELEMENTS
        │                        │                         │
        ▼                        ▼                         ▼
 HOLEY_SMI_ELEMENTS  ──► HOLEY_DOUBLE_ELEMENTS  ──► HOLEY_ELEMENTS

 transitions only go → and ↓ — never back
</pre>
<p><code>[1,2,3]</code> PACKED_SMI · <code>push(4.5)</code> → DOUBLE · <code>push('x')</code> → ELEMENTS · <code>arr[10]=1</code> (gap) or
<code>new Array(3)</code> → HOLEY. On holey arrays every read pays for a hole check + a prototype chain check.</p>

<h4>8 · Tiering: which compiler, when?</h4>
<table class="data-table">
<thead><tr><th>Tier</th><th>What it does</th><th>When (V8 12.x defaults, approx.)</th></tr></thead>
<tbody>
<tr><td>Ignition</td><td>interprets bytecode + collects feedback</td><td>first call (lazy compile)</td></tr>
<tr><td>Sparkplug</td><td>bytecode → machine code without optimization (super fast compile)</td><td>after the feedback vector, in <b>batches</b></td></tr>
<tr><td>Maglev</td><td>feedback-based optimizing JIT, fast compile</td><td>~400 invocations (<code>--invocation-count-for-maglev</code>) — ON in Chrome</td></tr>
<tr><td>TurboFan</td><td>full speculative optimization, inlining</td><td>~3000 invocations (<code>--invocation-count-for-turbofan</code>)</td></tr>
</tbody></table>
<p>In reality V8 counts a <b>budget</b> (≈ bytecode size × invocation count; loop back-edges use up budget too).
When an IC changes, tier-up is postponed a little (<code>--minimum-invocations-after-ic-update=500</code>) — "<b>hot and stable</b>".
For a long-running loop V8 uses <b>OSR</b> (on-stack replacement) to switch to optimized code in the middle of the loop.
Compilation happens on a <b>background thread</b> by default (concurrent) — the lab turns
<code>--no-concurrent-recompilation</code> ON to get a deterministic timeline.</p>
<p><b>Node 22 on this machine:</b> this build has Maglev <b>disabled</b> at compile time (<code>process.config.variables.v8_enable_maglev = 0</code>,
shown in the Real tab header), so the Real tab shows Ignition → Sparkplug → TurboFan. In Node 24 / Chrome Maglev is ON
(there the trace also shows <code>target MAGLEV</code>).</p>

<h4>9 · Deoptimization — when the speculation is wrong</h4>
<p>TurboFan/Maglev turn feedback into <b>assumptions</b> and insert checks: "the receiver's Map will be M3", "a and b will be Smis".
A check fails → <b>deopt</b>: the optimized frame is <i>translated</i> into an interpreter frame and execution continues from there in Ignition/Sparkplug.</p>
<table class="data-table">
<thead><tr><th>Reason (real V8 text)</th><th>When</th></tr></thead>
<tbody>
<tr><td><code>wrong map</code></td><td>the object's shape (Map) is not one of the maps seen when optimizing</td></tr>
<tr><td><code>not a Smi</code></td><td>the feedback was SignedSmall, then a double/string arrived (preset 6)</td></tr>
<tr><td><code>not a Number or Oddball</code></td><td>the feedback was Number, then a string/object arrived</td></tr>
<tr><td><code>Insufficient type feedback for …</code></td><td>that code path never ran before optimization (cold branch, <code>new Error</code> in a catch path…)</td></tr>
<tr><td><code>overflow</code> / <code>lost precision</code> / <code>division by zero</code></td><td>Smi math left the int32 range or stopped being an integer</td></tr>
<tr><td><code>out of bounds</code></td><td>a read outside the array while the feedback said in-bounds</td></tr>
</tbody></table>
<p>Kinds: <b>eager</b> (a check fails right away), <b>lazy</b> (an assumption was invalidated somewhere else — e.g. a prototype changed — the code is
"marked for deoptimization" and deopts on return). After many deopts V8 generalizes the feedback (Number/polymorphic/megamorphic).</p>

<h4>10 · Practical rules (for fast JS)</h4>
<ul>
<li>Give objects <b>all their properties in the same order</b> in the constructor/literal; don't add/delete properties later.</li>
<li>Use <code>obj.x = undefined</code> instead of <code>delete obj.x</code> (or use a Map for dynamic keys).</li>
<li>Keep hot functions <b>type-stable</b> (only Smis, or only doubles); don't mix types in arrays and don't create holes.</li>
<li>Avoid megamorphic sites (many shapes going through one function).</li>
<li>Measure: <code>node --trace-opt --trace-deopt app.js</code>, and in tests <code>--allow-natives-syntax</code> + <code>%GetOptimizationStatus</code>.</li>
</ul>

<h4>11 · Browser vs Node — same engine, different host</h4>
<p>Chrome and Node both use the <b>same V8</b> (the version can differ). Differences: Chrome has Maglev ON + <b>pointer compression</b>
(Smi = 31-bit), while the Node build has pointer compression OFF (Smi = 32-bit). Bytecode/trace formats change between V8 versions
(<code>LdaNamedProperty</code> in Node 18, <code>GetNamedProperty</code> in Node 22; target <code>TURBOFAN_JS</code> in Node 24) — the lab's parser
handles all of them and always shows the <b>Raw</b> output too.</p>
<p class="small muted">Explained model = <b>simplified model</b>: it counts calls (not a budget) and does not model OSR, inlining, field representations or the details
of slack tracking. Whenever in doubt, run the same code in the <b>Real V8</b> tab and compare with the real output.</p>
`;

const HI = `
<h4>1 · Big picture — tumhara code machine code kaise banta hai</h4>
<p>V8 ek <b>JIT (just-in-time) engine</b> hai: shuru mein code ko jaldi chalane ke liye <b>interpret</b> karta hai, aur jo hissa
<b>hot</b> (baar-baar chalne wala) hota hai use dheere-dheere zyada optimized machine code mein compile karta hai. Optimization
<b>speculative</b> hoti hai — "ab tak jo types/shapes dekhe, aage bhi wahi aayenge" — aur galat nikle toh <b>deopt</b>.</p>
<pre>
 Source text (UTF-16)
    │  Scanner: characters → tokens  (keyword, name, num, string, punctuator…)
    ▼
 Parser ──► AST              ← top-level: full parse.  Inner functions: sirf PRE-PARSE (lazy)
    │                          (syntax check + scope info; AST/bytecode pehli CALL pe banta hai)
    ▼
 Ignition (BytecodeGenerator) ──► bytecode + constant pool + feedback slot layout
    │   interpreter: register machine + ek ACCUMULATOR
    │   chalte-chalte FEEDBACK VECTOR bharta hai (inline caches: shapes, types, call targets)
    ▼
 Sparkplug ──────────► Maglev ──────────────► TurboFan
 (baseline: bytecode    (mid-tier: SSA graph,    (top-tier: sea-of-nodes, inlining,
  → machine code,        feedback-based,          escape analysis, type specialization,
  NO optimization)       fast compile)            slow compile, fastest code)
    ▲                                                   │
    └──────────── DEOPT (assumption tooti) ◄────────────┘   → wapas interpreter frame, feedback update, baad mein re-optimize
</pre>
<p><b>Is lab mein:</b> left editor mein code likho → <b>Run</b>. <b>Parse</b> tab = scanner tokens + AST (browser mein acorn se).
<b>Real V8</b> tab = tumhare local Node ka <i>asli</i> V8 output (<code>--print-bytecode</code>, <code>--trace-opt</code>, <code>--trace-deopt</code>,
<code>%DebugPrint</code>…). <b>Explained model</b> tab = simplified simulation jo step-by-step dikhata hai ki Maps, ICs, tiers kaise badalte hain.</p>

<h4>2 · Scanner (tokenizer)</h4>
<p>Scanner source ke characters ko <b>tokens</b> mein todta hai: <code>function</code> (keyword), <code>add</code> (identifier/name),
<code>(</code> (punctuator), <code>42</code> (number), <code>'hi'</code> (string)… Whitespace/comments skip hote hain (par line breaks ASI ke
liye yaad rakhe jaate hain). Identifier aur string constants <b>internalize</b> hote hain (ek hi copy, pointer-compare se equal).</p>

<h4>3 · Parser, AST aur lazy parsing (pre-parser)</h4>
<ul>
<li><b>AST</b> = code ka tree: <code>FunctionDeclaration → BlockStatement → ReturnStatement → BinaryExpression(+)</code>.</li>
<li><b>Lazy parsing:</b> page load pe zyada-tar functions kabhi call hi nahi hote. Isliye V8 inner functions ko sirf <b>pre-parse</b>
karta hai (syntax errors + kaunse variables bahar se capture hote hain), AST/bytecode nahi banata. Pehli call pe <b>full parse →
bytecode</b> ("lazy compile"). Isliye preset 9 mein <code>neverCalled</code> ka bytecode print hi nahi hota.</li>
<li><b>Eager heuristics:</b> <code>(function …)</code> — parenthesized function expression (IIFE pattern) ko V8 <b>eagerly</b> compile karta hai
(PIFE heuristic: "ye turant call hoga"), taaki baad mein dobara parse na karna pade. Preset 9 mein <code>alsoNeverCalled</code> kabhi call nahi hota
phir bhi uska bytecode print hota hai — humne Node 22 pe verify kiya.</li>
<li><b>Scope analysis:</b> jo variable kisi closure ne capture kiya woh <b>context</b> (heap) mein jaata hai, baaki <b>registers</b> mein.</li>
</ul>

<h4>4 · Ignition bytecode — register machine + accumulator</h4>
<pre>
function add(a, b) { return a + b; }
   23 S> Ldar a1          ; accumulator = b          (a0 = pehla param, a1 = doosra)
   32 E> Add a0, [0]      ; accumulator = a + acc;   [0] = FEEDBACK SLOT (types record honge)
   36 S> Return           ; accumulator return
</pre>
<ul>
<li><b>Accumulator</b>: zyada-tar instructions ka implicit input/output (isse bytecode chhota rehta hai).</li>
<li><b>Registers</b> <code>r0, r1…</code> = locals/temporaries (stack frame mein), <code>a0, a1…</code> = arguments, <code>&lt;this&gt;</code>, <code>&lt;context&gt;</code>.</li>
<li><code>[n]</code> = index: <b>constant pool</b> entry (names, strings, inner function info) ya <b>feedback slot</b> ya immediate — opcode pe depend.</li>
<li><code>23 S&gt;</code> / <code>32 E&gt;</code> = <b>source position</b> (character offset) — <b>S</b>tatement ya <b>E</b>xpression. Lab mein row pe click karo → source highlight.</li>
<li><b>Handler table</b>: try/catch ka range → catch handler offset. <b>JumpLoop</b> = loop back-edge (yahin OSR / interrupt checks).</li>
</ul>

<h4>5 · Feedback vector & inline caches (ICs)</h4>
<p>Har property access, operator, call ke paas ek <b>feedback slot</b> hota hai. V8 ise <b>lazily</b> allocate karta hai
(<code>--invocation-count-for-feedback-allocation=8</code>: ~8 calls ke baad) — usse pehle kuch record nahi hota.</p>
<table class="data-table">
<thead><tr><th>IC state</th><th>Matlab</th><th>Speed</th></tr></thead>
<tbody>
<tr><td>uninitialized</td><td>site abhi chali nahi (ya feedback vector nahi)</td><td>—</td></tr>
<tr><td><b>monomorphic</b></td><td>sirf <b>1 Map</b> dekha → ek map-compare + fixed offset load</td><td>🚀 sabse fast</td></tr>
<tr><td>polymorphic</td><td><b>2–4 Maps</b> → chhoti list check</td><td>🙂 theek</td></tr>
<tr><td>megamorphic</td><td>&gt;4 Maps → global stub cache (hash lookup), specialization nahi</td><td>🐢 slow</td></tr>
</tbody></table>
<p>Operators ka feedback ek <b>lattice</b> hai jo sirf upar jaata hai:
<code>None → SignedSmall (Smi) → Number (double) → NumberOrOddball → Any</code> (aur <code>String</code> sirf jab dono strings).</p>

<h4>6 · Hidden classes (V8 inhe "Maps" kehta hai)</h4>
<p>Har object ke pehle word mein ek <b>Map pointer</b> hota hai. Map batata hai: kaunsi properties, kis <b>order</b> mein, kis
<b>offset</b> pe (field index), in-object ya out-of-object, elements kind, prototype. Values object mein hoti hain, layout Map mein.</p>
<pre>
 {}  ── Object root Map M1 (4 in-object slots reserved)
          │ +x
          ▼
         M2 {x}            ← back pointer M2 → M1
          │ +y
          ▼
         M3 {x, y}  ◄── a = {}; a.x=1; a.y=2     aur   b = {}; b.x=5; b.y=6   → SAME Map
          │ +z
          ▼
         M4 {x, y, z}

 {y, x} order alag → transition tree ki alag branch → ALAG Map (IC ke liye alag shape!)
</pre>
<ul>
<li><b>Same properties + same order + same "root"</b> = same Map. Object literal <code>{x, y}</code> ka root "literal map (2 slots)" hota hai,
<code>{}</code> ka root Object initial map, <code>new Point()</code> ka root <code>Point</code> ka initial map — isliye <code>{x:1,y:2}</code> aur
<code>{}</code>+<code>.x</code>+<code>.y</code> <i>alag</i> Maps hain (Real tab mein <code>%HaveSameMap</code> se verify karo).</li>
<li><b>In-object vs backing store:</b> root ke reserved slots bhar gaye toh nayi properties <code>properties[]</code> array mein jaati hain (ek extra hop).
Constructors ke liye V8 <b>slack tracking</b> karta hai: initial map mein (gine hue <code>this.x =</code> + 8) slots, aur 7 constructions ke baad
jo use nahi hue woh hata deta hai (Real tab: <code>Map[104]</code> = 10 slots for <code>Point</code>).</li>
<li><b>Dictionary (slow) mode:</b> <code>delete</code> (Node 22/24 pe last property pe bhi — humne test kiya; Node 18 ke V8 10.2 mein last-added
property ka map rollback hota tha), bahut saari dynamic keys, etc. → properties hash table mein; shape-based ICs ka fast path khatam.</li>
<li><b>Field representation</b> (Smi / Double / HeapObject / Tagged) bhi Map mein hoti hai; type badla toh Map <i>deprecate</i> hoke naya ban sakta hai
(model ise ignore karta hai — simplified).</li>
</ul>

<h4>7 · Elements kinds (arrays)</h4>
<pre>
 PACKED_SMI_ELEMENTS ──► PACKED_DOUBLE_ELEMENTS ──► PACKED_ELEMENTS
        │                        │                         │
        ▼                        ▼                         ▼
 HOLEY_SMI_ELEMENTS  ──► HOLEY_DOUBLE_ELEMENTS  ──► HOLEY_ELEMENTS

 transitions sirf → aur ↓ — kabhi wapas nahi
</pre>
<p><code>[1,2,3]</code> PACKED_SMI · <code>push(4.5)</code> → DOUBLE · <code>push('x')</code> → ELEMENTS · <code>arr[10]=1</code> (gap) ya
<code>new Array(3)</code> → HOLEY. Holey arrays pe har read pe hole-check + prototype chain check lagta hai.</p>

<h4>8 · Tiering: kab kaun sa compiler?</h4>
<table class="data-table">
<thead><tr><th>Tier</th><th>Kya karta hai</th><th>Kab (V8 12.x defaults, approx)</th></tr></thead>
<tbody>
<tr><td>Ignition</td><td>bytecode interpret + feedback collect</td><td>pehli call (lazy compile)</td></tr>
<tr><td>Sparkplug</td><td>bytecode → machine code, bina optimization (super fast compile)</td><td>feedback vector ke baad, <b>batch</b> mein</td></tr>
<tr><td>Maglev</td><td>feedback-based optimizing JIT, fast compile</td><td>~400 invocations (<code>--invocation-count-for-maglev</code>) — Chrome mein ON</td></tr>
<tr><td>TurboFan</td><td>full speculative optimization, inlining</td><td>~3000 invocations (<code>--invocation-count-for-turbofan</code>)</td></tr>
</tbody></table>
<p>Asal mein V8 ek <b>budget</b> ginta hai (≈ bytecode size × invocation count; loop back-edges bhi budget khaate hain).
IC badle toh tier-up thoda tal jaata hai (<code>--minimum-invocations-after-ic-update=500</code>) — "<b>hot and stable</b>".
Lambi chalti loop ko V8 <b>OSR</b> (on-stack replacement) se beech mein hi optimized code pe switch kar deta hai.
Compilation by default <b>background thread</b> pe hoti hai (concurrent) — lab mein deterministic timeline ke liye
<code>--no-concurrent-recompilation</code> ON rakha hai.</p>
<p><b>Is machine ka Node 22:</b> is build mein Maglev compile-time pe hi <b>disabled</b> hai (<code>process.config.variables.v8_enable_maglev = 0</code>,
Real tab ke header mein dikhta hai), isliye Real tab mein Ignition → Sparkplug → TurboFan dikhega. Node 24 / Chrome mein Maglev ON hai
(wahan trace mein <code>target MAGLEV</code> bhi dikhta hai).</p>

<h4>9 · Deoptimization — jab speculation galat nikle</h4>
<p>TurboFan/Maglev feedback ko <b>assumptions</b> bana ke checks daalte hain: "receiver ka Map M3 hi hoga", "a aur b Smi honge".
Check fail → <b>deopt</b>: optimized frame ko interpreter frame mein <i>translate</i> karke wahi se Ignition/Sparkplug mein continue.</p>
<table class="data-table">
<thead><tr><th>Reason (asli V8 text)</th><th>Kab</th></tr></thead>
<tbody>
<tr><td><code>wrong map</code></td><td>object ka shape (Map) un maps mein nahi jo optimize karte waqt dekhe the</td></tr>
<tr><td><code>not a Smi</code></td><td>SignedSmall feedback tha, double/string aaya (preset 6)</td></tr>
<tr><td><code>not a Number or Oddball</code></td><td>Number feedback tha, string/object aaya</td></tr>
<tr><td><code>Insufficient type feedback for …</code></td><td>wo code path optimize ke waqt kabhi chala hi nahi tha (cold branch, <code>new Error</code> in catch path…)</td></tr>
<tr><td><code>overflow</code> / <code>lost precision</code> / <code>division by zero</code></td><td>Smi math int32 range ya integer-ness se bahar</td></tr>
<tr><td><code>out of bounds</code></td><td>array ke bahar read jabki feedback in-bounds tha</td></tr>
</tbody></table>
<p>Kinds: <b>eager</b> (check fail turant), <b>lazy</b> (kisi aur jagah koi assumption invalidate hui — e.g. prototype badla — code ko
"marked for deoptimization", return pe deopt). Bahut baar deopt → V8 feedback generalize karta hai (Number/polymorphic/megamorphic).</p>

<h4>10 · Practical rules (fast JS ke liye)</h4>
<ul>
<li>Objects ko constructor/literal mein <b>saari properties ek hi order</b> mein do; baad mein properties add/delete mat karo.</li>
<li><code>delete obj.x</code> ki jagah <code>obj.x = undefined</code> (ya Map use karo dynamic keys ke liye).</li>
<li>Hot functions ko <b>type-stable</b> rakho (Smi hi Smi, ya double hi double); arrays mein types mix mat karo, holes mat banao.</li>
<li>Megamorphic sites (bahut saare shapes ek hi function mein) se bacho.</li>
<li>Measure karo: <code>node --trace-opt --trace-deopt app.js</code>, aur tests mein <code>--allow-natives-syntax</code> + <code>%GetOptimizationStatus</code>.</li>
</ul>

<h4>11 · Browser vs Node — same engine, alag host</h4>
<p>Chrome aur Node dono mein <b>same V8</b> hai (version alag ho sakta hai). Differences: Chrome mein Maglev ON + <b>pointer compression</b>
(Smi = 31-bit) jabki Node build mein pointer compression OFF (Smi = 32-bit). Bytecode/trace formats V8 version ke saath badalte hain
(Node 18 mein <code>LdaNamedProperty</code>, Node 22 mein <code>GetNamedProperty</code>; Node 24 mein target <code>TURBOFAN_JS</code>) — lab ka parser
in sab ko handle karta hai aur hamesha <b>Raw</b> output bhi dikhata hai.</p>
<p class="small muted">Explained model = <b>simplified model</b>: calls ginta hai (budget nahi), OSR/inlining/field representations/slack tracking
details model nahi karta. Jo bhi doubt ho, <b>Real V8</b> tab mein usi code ko chalake asli output se match karo.</p>
`;

export const THEORY = bi(EN, HI);
