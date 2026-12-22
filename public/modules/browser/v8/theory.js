// Runtime Lab — V8 module theory (trusted HTML written by us; Hinglish).
export const THEORY = `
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
