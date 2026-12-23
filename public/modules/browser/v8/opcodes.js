// Runtime Lab — Ignition bytecode cheat-sheet (English + Hinglish via bi()). DOM-free.
// Names follow V8 12.x/13.x (Node 22/24). Old names (Node 18, V8 10.2) are aliased.
// Operand roles mirror src/interpreter/bytecodes.h: reg, regOut, regList, count, name/const (constant pool index),
// slot (feedback vector slot), imm (immediate), flag, ctx (context slot index), depth, jump, runtime, intrinsic.

import { L, T, bi } from '../../../shared/i18n.js';

const ACC = '**accumulator**';

/** opcode → [description (string or bi(en, hi)), operand roles] */
export const OPCODES = {
  // ---- loads into the accumulator
  LdaZero: [`${ACC} = 0 (Smi zero).`, []],
  LdaSmi: [bi(`${ACC} = a small integer (Smi) encoded directly in the bytecode.`, `${ACC} = chhota integer (Smi) jo seedha bytecode mein encoded hai.`), ['imm']],
  LdaUndefined: [`${ACC} = undefined.`, []],
  LdaNull: [`${ACC} = null.`, []],
  LdaTheHole: [bi(`${ACC} = "the hole" (internal marker for TDZ / empty slots).`, `${ACC} = "the hole" (TDZ / empty slot ka internal marker).`), []],
  LdaTrue: [`${ACC} = true.`, []],
  LdaFalse: [`${ACC} = false.`, []],
  LdaConstant: [bi(`${ACC} = an entry from the constant pool (string, number, function info…).`, `${ACC} = constant pool ki entry (string, number, function info…).`), ['const']],
  LdaGlobal: [bi(`Load a global variable (e.g. \`console\`) → ${ACC}. The feedback slot caches the global property cell.`, `Global variable load (e.g. \`console\`) → ${ACC}. Feedback slot global property cell cache karta hai.`), ['name', 'slot']],
  LdaGlobalInsideTypeof: [bi(`Global load inside \`typeof x\` (no ReferenceError for a missing global).`, `\`typeof x\` ke andar global load (missing global pe ReferenceError nahi).`), ['name', 'slot']],
  StaGlobal: [bi(`Store ${ACC} into a global variable.`, `${ACC} ko global variable mein store.`), ['name', 'slot']],
  LdaContextSlot: [bi(`Value from a slot of a closure context (outer scope) → ${ACC}.`, `Closure context (outer scope) ke slot se value → ${ACC}.`), ['reg', 'ctx', 'depth']],
  LdaImmutableContextSlot: [bi(`A **const/immutable** variable of an outer scope → ${ACC}.`, `Outer scope ka **const/immutable** variable → ${ACC}.`), ['reg', 'ctx', 'depth']],
  LdaCurrentContextSlot: [bi(`Load from a slot of the current function context (captured variable).`, `Current function context ke slot se load (captured variable).`), ['ctx']],
  LdaImmutableCurrentContextSlot: [bi(`Load an immutable slot of the current context — a parameter/const captured by a closure.`, `Current context ka immutable slot load — closure mein captured parameter/const.`), ['ctx']],
  StaContextSlot: [bi(`${ACC} → outer context slot (writes a captured variable).`, `${ACC} → outer context slot (captured variable likhna).`), ['reg', 'ctx', 'depth']],
  StaCurrentContextSlot: [bi(`${ACC} → current context slot. A variable captured by a closure lives in the **context**, not in a register.`, `${ACC} → current context slot. Jo variable kisi closure ne capture kiya hai woh register mein nahi, **context** mein rehta hai.`), ['ctx']],
  LdaLookupSlot: [`Dynamic scope lookup (eval/with) — slow path.`, ['name']],
  Ldar: [`Register → ${ACC} ("Load accumulator from register").`, ['reg']],
  Star: [`${ACC} → register ("Store accumulator to register").`, ['regOut']],
  Mov: [bi(`Copy a register to another register (accumulator untouched).`, `Register se register copy (accumulator untouched).`), ['reg', 'regOut']],
  PushContext: [bi(`Push a new context (scope); the old context is saved in a register.`, `Naya context (scope) push; purana context register mein save.`), ['regOut']],
  PopContext: [bi(`Restore the saved context (the scope ends).`, `Saved context wapas restore (scope khatam).`), ['reg']],

  // ---- property access (inline caches!)
  GetNamedProperty: [bi(`Load \`obj.name\` → ${ACC}. **Inline cache**: the feedback slot records the receiver's Maps (mono/poly/mega).`, `\`obj.name\` load → ${ACC}. **Inline cache**: feedback slot mein receiver ke Maps record hote hain (mono/poly/mega).`), ['reg', 'name', 'slot']],
  GetNamedPropertyFromSuper: [`\`super.name\` load.`, ['reg', 'name', 'slot']],
  GetKeyedProperty: [bi(`Load \`obj[key]\` (key in ${ACC}) → ${ACC}. Keyed IC: Maps + elements kind feedback.`, `\`obj[key]\` load (key ${ACC} mein) → ${ACC}. Keyed IC: Maps + elements kind feedback.`), ['reg', 'slot']],
  SetNamedProperty: [bi(`Store \`obj.name = acc\`. The store IC also caches the map transition.`, `\`obj.name = ${'acc'}\` store. Store IC map transition bhi cache karta hai.`), ['reg', 'name', 'slot']],
  DefineNamedOwnProperty: [bi(`Define an **own** property in an object literal / class field (no setter is called).`, `Object literal / class field mein **own** property define (setter call nahi hota).`), ['reg', 'name', 'slot']],
  SetKeyedProperty: [bi(`Store \`obj[key] = acc\` (keyed IC; may trigger an elements kind transition).`, `\`obj[key] = acc\` store (keyed IC; elements kind transition ho sakta hai).`), ['reg', 'reg', 'slot']],
  DefineKeyedOwnProperty: [bi(`Define an own property with a computed key.`, `Computed key ke saath own property define.`), ['reg', 'reg', 'flag', 'slot']],
  StaInArrayLiteral: [bi(`Store an element of an array literal.`, `Array literal ke element ko store.`), ['reg', 'reg', 'slot']],
  DefineKeyedOwnPropertyInLiteral: [bi(`Define a computed key in a literal.`, `Literal mein computed key define.`), ['reg', 'reg', 'flag', 'slot']],
  DeletePropertyStrict: [bi(`\`delete obj[key]\` (strict). The object can switch to dictionary mode!`, `\`delete obj[key]\` (strict). Object dictionary mode mein ja sakta hai!`), ['reg']],
  DeletePropertySloppy: [bi(`\`delete obj[key]\` (sloppy). The object can switch to dictionary mode!`, `\`delete obj[key]\` (sloppy). Object dictionary mode mein ja sakta hai!`), ['reg']],

  // ---- arithmetic (feedback slot = type feedback for TurboFan)
  Add: [bi(`${ACC} = reg + ${ACC}. The feedback slot records the operand types (SignedSmall/Number/String/Any).`, `${ACC} = reg + ${ACC}. Feedback slot operand types record karta hai (SignedSmall/Number/String/Any).`), ['reg', 'slot']],
  Sub: [`${ACC} = reg − ${ACC} (with type feedback).`, ['reg', 'slot']],
  Mul: [`${ACC} = reg × ${ACC} (with type feedback).`, ['reg', 'slot']],
  Div: [`${ACC} = reg ÷ ${ACC} (with type feedback).`, ['reg', 'slot']],
  Mod: [`${ACC} = reg % ${ACC}.`, ['reg', 'slot']],
  Exp: [`${ACC} = reg ** ${ACC}.`, ['reg', 'slot']],
  BitwiseOr: [`${ACC} = reg | ${ACC}.`, ['reg', 'slot']],
  BitwiseXor: [`${ACC} = reg ^ ${ACC}.`, ['reg', 'slot']],
  BitwiseAnd: [`${ACC} = reg & ${ACC}.`, ['reg', 'slot']],
  ShiftLeft: [`${ACC} = reg << ${ACC}.`, ['reg', 'slot']],
  ShiftRight: [`${ACC} = reg >> ${ACC}.`, ['reg', 'slot']],
  ShiftRightLogical: [`${ACC} = reg >>> ${ACC}.`, ['reg', 'slot']],
  AddSmi: [bi(`${ACC} = ${ACC} + a small constant (immediate) — e.g. \`x + 1\`.`, `${ACC} = ${ACC} + chhota constant (immediate) — e.g. \`x + 1\`.`), ['imm', 'slot']],
  SubSmi: [`${ACC} = ${ACC} − immediate.`, ['imm', 'slot']],
  MulSmi: [`${ACC} = ${ACC} × immediate.`, ['imm', 'slot']],
  DivSmi: [`${ACC} = ${ACC} ÷ immediate.`, ['imm', 'slot']],
  ModSmi: [`${ACC} = ${ACC} % immediate.`, ['imm', 'slot']],
  ExpSmi: [`${ACC} = ${ACC} ** immediate.`, ['imm', 'slot']],
  BitwiseOrSmi: [`${ACC} = ${ACC} | immediate.`, ['imm', 'slot']],
  BitwiseAndSmi: [`${ACC} = ${ACC} & immediate.`, ['imm', 'slot']],
  BitwiseXorSmi: [`${ACC} = ${ACC} ^ immediate.`, ['imm', 'slot']],
  ShiftLeftSmi: [`${ACC} = ${ACC} << immediate.`, ['imm', 'slot']],
  ShiftRightSmi: [`${ACC} = ${ACC} >> immediate.`, ['imm', 'slot']],
  ShiftRightLogicalSmi: [`${ACC} = ${ACC} >>> immediate.`, ['imm', 'slot']],
  Inc: [bi(`${ACC}++ (e.g. \`i++\`), with feedback.`, `${ACC}++ (e.g. \`i++\`), feedback ke saath.`), ['slot']],
  Dec: [bi(`${ACC}--, with feedback.`, `${ACC}-- , feedback ke saath.`), ['slot']],
  Negate: [`${ACC} = −${ACC}.`, ['slot']],
  BitwiseNot: [`${ACC} = ~${ACC}.`, ['slot']],
  ToBooleanLogicalNot: [bi(`${ACC} = !${ACC} (ToBoolean first).`, `${ACC} = !${ACC} (pehle ToBoolean).`), []],
  LogicalNot: [`${ACC} = !${ACC} (already boolean).`, []],
  TypeOf: [`${ACC} = typeof ${ACC}.`, ['slot']],

  // ---- comparisons
  TestEqual: [bi(`${ACC} = (reg == ${ACC}). Compare feedback is recorded.`, `${ACC} = (reg == ${ACC}). Compare feedback record hota hai.`), ['reg', 'slot']],
  TestEqualStrict: [`${ACC} = (reg === ${ACC}).`, ['reg', 'slot']],
  TestLessThan: [bi(`${ACC} = (reg < ${ACC}). Common in loop conditions.`, `${ACC} = (reg < ${ACC}). Loop conditions mein common.`), ['reg', 'slot']],
  TestGreaterThan: [`${ACC} = (reg > ${ACC}).`, ['reg', 'slot']],
  TestLessThanOrEqual: [`${ACC} = (reg <= ${ACC}).`, ['reg', 'slot']],
  TestGreaterThanOrEqual: [`${ACC} = (reg >= ${ACC}).`, ['reg', 'slot']],
  TestReferenceEqual: [`${ACC} = (reg === ${ACC}) pointer comparison (no feedback).`, ['reg']],
  TestInstanceOf: [`${ACC} = reg instanceof ${ACC}.`, ['reg', 'slot']],
  TestIn: [`${ACC} = reg in ${ACC}.`, ['reg', 'slot']],
  TestUndetectable: [bi(`${ACC} == null check (also covers the document.all edge case).`, `${ACC} == null check (document.all wala edge case bhi).`), []],
  TestNull: [`${ACC} === null?`, []],
  TestUndefined: [`${ACC} === undefined?`, []],
  TestTypeOf: [bi(`Fused check for \`typeof x === '...'\`.`, `\`typeof x === '...'\` ka fused check.`), ['flag']],

  // ---- conversions
  ToName: [bi(`Convert ${ACC} to a property key (string/symbol).`, `${ACC} ko property key (string/symbol) mein convert.`), []],
  ToNumber: [`${ACC} = ToNumber(${ACC}).`, ['slot']],
  ToNumeric: [bi(`${ACC} = ToNumeric(${ACC}) (number or BigInt) — e.g. before \`x++\`.`, `${ACC} = ToNumeric(${ACC}) (number ya BigInt) — e.g. \`x++\` se pehle.`), ['slot']],
  ToObject: [bi(`Convert ${ACC} to an object, into a register.`, `${ACC} ko object mein convert, register mein.`), ['regOut']],
  ToString: [bi(`${ACC} = ToString(${ACC}) — used by template literals.`, `${ACC} = ToString(${ACC}) — template literals mein.`), []],
  ToBoolean: [`${ACC} = ToBoolean(${ACC}).`, []],

  // ---- literals & closures
  CreateRegExpLiteral: [bi(`Create a RegExp literal object.`, `RegExp literal object banao.`), ['const', 'slot', 'flag']],
  CreateArrayLiteral: [bi(`Clone from the array literal **boilerplate** — the elements kind comes from the boilerplate.`, `Array literal **boilerplate** se clone — elements kind boilerplate se aata hai.`), ['const', 'slot', 'flag']],
  CreateArrayFromIterable: [bi(`Array from a spread \`[...it]\`.`, `Spread \`[...it]\` se array.`), []],
  CreateEmptyArrayLiteral: [`\`[]\` — empty array (PACKED_SMI_ELEMENTS).`, ['slot']],
  CreateObjectLiteral: [bi(`Fast clone from the object literal **boilerplate** — same literal = same Map (hidden class).`, `Object literal **boilerplate** se fast clone — same literal = same Map (hidden class).`), ['const', 'slot', 'flag']],
  CreateEmptyObjectLiteral: [bi(`\`{}\` — the Object function's initial Map (4 in-object slots).`, `\`{}\` — Object function ka initial Map (4 in-object slots).`), []],
  CloneObject: [`Object spread \`{...obj}\`.`, ['reg', 'flag', 'slot']],
  CreateClosure: [bi(`Create a new closure (JSFunction) from the inner function's **SharedFunctionInfo** — the current context is captured. The body is still lazy!`, `Inner function ke **SharedFunctionInfo** se naya closure (JSFunction) banao — current context capture hota hai. Body abhi lazy hai!`), ['const', 'slot', 'flag']],
  CreateBlockContext: [bi(`Context for a block scope (when closures captured let/const).`, `Block scope ke liye context (closures ne let/const capture kiye ho).`), ['const']],
  CreateCatchContext: [bi(`Context for catch (e).`, `catch (e) ke liye context.`), ['reg', 'const']],
  CreateFunctionContext: [bi(`Create the function's context — variables captured by closures live here (not in registers).`, `Function ka context banao — jo variables closures capture karte hain woh yahan jaate hain (registers mein nahi).`), ['const', 'count']],
  CreateEvalContext: [bi(`Context for eval.`, `eval ke liye context.`), ['const', 'count']],
  CreateWithContext: [bi(`Context of a with statement.`, `with statement ka context.`), ['reg', 'const']],
  CreateMappedArguments: [bi(`Create the sloppy-mode **\`arguments\`** object (mapped/aliased to the params) — a bit costly.`, `Sloppy-mode **\`arguments\`** object (params se mapped/aliased) banao — thoda costly.`), []],
  CreateUnmappedArguments: [`Strict-mode \`arguments\` object (unmapped).`, []],
  CreateRestParameter: [bi(`Create the \`...rest\` array.`, `\`...rest\` array banao.`), []],

  // ---- control flow
  Jump: [bi(`Unconditional jump (forward).`, `Unconditional jump (aage).`), ['jump']],
  JumpConstant: [bi(`Jump (the offset is in the constant pool).`, `Jump (offset constant pool mein).`), ['const']],
  JumpLoop: [bi(`The loop's **back-edge** (jump backwards). The interrupt/stack check runs here and the **tiering budget** goes down — hot loops trigger **OSR** from here.`, `Loop ka **back-edge** (peeche jump). Yahan interrupt/stack check + **tiering budget** ghatta hai — hot loops yahin se **OSR** trigger karte hain.`), ['jump', 'imm', 'slot']],
  JumpIfTrue: [bi(`Jump if ${ACC} is true.`, `${ACC} true hai toh jump.`), ['jump']],
  JumpIfFalse: [bi(`Jump if ${ACC} is false (if/loop condition failed).`, `${ACC} false hai toh jump (if/loop condition fail).`), ['jump']],
  JumpIfToBooleanTrue: [`ToBoolean(${ACC}) true → jump.`, ['jump']],
  JumpIfToBooleanFalse: [`ToBoolean(${ACC}) false → jump.`, ['jump']],
  JumpIfNull: [`${ACC} === null → jump.`, ['jump']],
  JumpIfNotNull: [`${ACC} !== null → jump.`, ['jump']],
  JumpIfUndefined: [`${ACC} === undefined → jump.`, ['jump']],
  JumpIfNotUndefined: [`${ACC} !== undefined → jump.`, ['jump']],
  JumpIfUndefinedOrNull: [`${ACC} null/undefined → jump (\`??\`, \`?.\`).`, ['jump']],
  JumpIfJSReceiver: [bi(`${ACC} is an object → jump.`, `${ACC} object hai → jump.`), ['jump']],
  JumpIfForInDone: [bi(`for-in finished → jump.`, `for-in khatam → jump.`), ['jump', 'reg', 'reg']],
  SwitchOnSmiNoFeedback: [`Jump table (switch / generators).`, ['const', 'count', 'imm']],
  SwitchOnGeneratorState: [bi(`On generator resume, jump to the right place.`, `Generator resume pe sahi jagah jump.`), ['reg', 'const', 'count']],

  // ---- calls
  CallProperty: [bi(`Method call \`obj.f(...)\` — receiver + args register list. The call IC records the target function.`, `Method call \`obj.f(...)\` — receiver + args register list. Call IC target function record karta hai.`), ['reg', 'regList', 'count', 'slot']],
  CallProperty0: [`Method call, 0 args: callee, receiver.`, ['reg', 'reg', 'slot']],
  CallProperty1: [`Method call, 1 arg: callee, receiver, arg1 — e.g. \`console.log(x)\`.`, ['reg', 'reg', 'reg', 'slot']],
  CallProperty2: [`Method call, 2 args.`, ['reg', 'reg', 'reg', 'reg', 'slot']],
  CallUndefinedReceiver: [`Plain function call \`f(...)\` (this = undefined).`, ['reg', 'regList', 'count', 'slot']],
  CallUndefinedReceiver0: [`Plain call \`f()\`.`, ['reg', 'slot']],
  CallUndefinedReceiver1: [`Plain call \`f(a)\`.`, ['reg', 'reg', 'slot']],
  CallUndefinedReceiver2: [`Plain call \`f(a, b)\`.`, ['reg', 'reg', 'reg', 'slot']],
  CallAnyReceiver: [bi(`Call where the receiver can be anything.`, `Call jahan receiver kuch bhi ho sakta hai.`), ['reg', 'regList', 'count', 'slot']],
  CallWithSpread: [`\`f(...args)\` call.`, ['reg', 'regList', 'count', 'slot']],
  CallRuntime: [bi(`Call a V8 C++ **runtime function** (slow path / internals).`, `V8 ke C++ **runtime function** ko call (slow path / internals).`), ['runtime', 'regList', 'count']],
  CallRuntimeForPair: [bi(`Runtime call that returns 2 values.`, `Runtime call jo 2 values return kare.`), ['runtime', 'regList', 'count', 'regOut']],
  CallJSRuntime: [bi(`Call a V8 builtin implemented in JS.`, `V8 ka JS-implemented builtin call.`), ['const', 'regList', 'count']],
  InvokeIntrinsic: [`V8 intrinsic (inline-able helper) call.`, ['intrinsic', 'regList', 'count']],
  Construct: [bi(`\`new F(...)\` — constructor + args; new.target is in ${ACC}. Construct feedback is recorded too.`, `\`new F(...)\` — constructor + args; new.target ${ACC} mein. Construct feedback bhi record hota hai.`), ['reg', 'regList', 'count', 'slot']],
  ConstructWithSpread: [`\`new F(...args)\`.`, ['reg', 'regList', 'count', 'slot']],
  ConstructForwardAllArgs: [bi(`\`super(...arguments)\` in a derived constructor.`, `Derived constructor mein \`super(...arguments)\`.`), ['reg', 'slot']],
  GetSuperConstructor: [bi(`Get the parent class constructor.`, `Parent class constructor nikaalo.`), ['regOut']],
  Return: [bi(`Return ${ACC} from the function. (The interrupt budget is checked here too.)`, `Function se ${ACC} return karo. (Yahan bhi interrupt budget check hota hai.)`), []],
  Throw: [bi(`Throw ${ACC} → look up the handler table and jump to the catch block.`, `${ACC} ko throw karo → handler table dekh ke catch block pe jump.`), []],
  ReThrow: [bi(`Throw the exception again (after finally).`, `Exception dobara throw (finally ke baad).`), []],
  SetPendingMessage: [`Pending exception message save/restore (try/catch/finally bookkeeping).`, []],
  ThrowReferenceErrorIfHole: [bi(`ReferenceError if ${ACC} is "the hole" — **TDZ** check (let/const used before initialization).`, `${ACC} "hole" hai toh ReferenceError — **TDZ** check (let/const initialize hone se pehle use).`), ['name']],
  ThrowSuperNotCalledIfHole: [bi(`super() was not called → ReferenceError.`, `super() call nahi hua → ReferenceError.`), []],
  ThrowSuperAlreadyCalledIfNotHole: [bi(`super() called twice → error.`, `super() do baar call → error.`), []],
  ThrowIfNotSuperConstructor: [bi(`The extends target is not a constructor → TypeError.`, `extends target constructor nahi hai → TypeError.`), ['reg']],

  // ---- iteration / generators / misc
  GetIterator: [`\`obj[Symbol.iterator]()\` call (for-of / spread).`, ['reg', 'slot', 'slot']],
  ForInEnumerate: [bi(`Enumerate the keys for for-in (may use the enum cache).`, `for-in ke liye keys enumerate (enum cache use ho sakta hai).`), ['reg']],
  ForInPrepare: [`for-in state setup.`, ['regOut', 'slot']],
  ForInNext: [`Next for-in key.`, ['reg', 'reg', 'regList', 'slot']],
  ForInStep: [`for-in index++.`, ['reg']],
  SuspendGenerator: [`Generator/async function suspend (yield/await).`, ['reg', 'regList', 'count', 'imm']],
  ResumeGenerator: [`Generator resume → registers restore.`, ['reg', 'regList', 'count']],
  Debugger: [`\`debugger\` statement.`, []],
  IncBlockCounter: [`Code coverage counter.`, ['imm']],
  Abort: [`Internal abort (should never happen).`, ['imm']],
  Illegal: [`Invalid bytecode.`, []],
  Nop: [bi(`Does nothing.`, `Kuch nahi.`), []],
  StackCheck: [bi(`Stack overflow / interrupt check (older V8; newer V8 merges it into JumpLoop / function entry).`, `Stack overflow / interrupt check (purane V8 mein; naye V8 mein JumpLoop/function entry mein merged).`), []],
};

// Node 18 (V8 10.2) spellings
const ALIASES = {
  LdaNamedProperty: 'GetNamedProperty',
  LdaNamedPropertyFromSuper: 'GetNamedPropertyFromSuper',
  LdaKeyedProperty: 'GetKeyedProperty',
  StaNamedProperty: 'SetNamedProperty',
  StaNamedOwnProperty: 'DefineNamedOwnProperty',
  StaKeyedProperty: 'SetKeyedProperty',
  StaKeyedPropertyAsDefine: 'DefineKeyedOwnProperty',
  StaDataPropertyInLiteral: 'DefineKeyedOwnPropertyInLiteral',
};

const ROLE_TEXT = {
  reg: 'register',
  regOut: 'output register',
  regList: 'register list',
  count: 'count',
  name: 'constant pool index (name)',
  const: 'constant pool index',
  slot: 'feedback vector slot',
  imm: 'immediate value',
  flag: 'flags',
  ctx: 'context slot index',
  depth: 'context depth',
  jump: 'jump offset',
  runtime: 'runtime function id',
  intrinsic: 'intrinsic id',
};

/** Split "LdaSmi.Wide" → { base:'LdaSmi', prefix:'Wide' } and "Star3" → { base:'Star', shortReg:'r3' } */
export function baseOpcode(op) {
  const [name, prefix] = String(op).split('.');
  const sm = /^Star(\d+)$/.exec(name);
  if (sm) return { base: 'Star', prefix: prefix || null, shortReg: `r${sm[1]}`, original: op };
  return { base: ALIASES[name] || name, prefix: prefix || null, alias: ALIASES[name] ? name : null, original: op };
}

export function opcodeInfo(op) {
  const b = baseOpcode(op);
  const e = OPCODES[b.base];
  // resolved for the current language (called at render time)
  let text = e ? T(e[0]) : genericText(b.base);
  if (b.shortReg)
    text = L(
      `Short form: \`Star ${b.shortReg}\` — ${ACC} → register ${b.shortReg}. (1-byte opcode for frequently used registers)`,
      `Short form: \`Star ${b.shortReg}\` — ${ACC} → register ${b.shortReg}. (Frequently-used registers ke liye 1-byte opcode)`
    );
  const bits = b.prefix === 'Wide' ? '16' : '32';
  if (b.prefix) text += L(` _(.${b.prefix} prefix: operands are ${bits}-bit because a value was large)_`, ` _(.${b.prefix} prefix: operands ${bits}-bit hain kyunki value badi thi)_`);
  if (b.alias) text += L(` _(name in newer V8 versions: ${b.base})_`, ` _(V8 ke naye versions mein naam: ${b.base})_`);
  return { ...b, text, roles: e ? e[1] : null, family: familyOf(b.base) };
}

function genericText(name) {
  if (/^Lda/.test(name)) return L(`Load something into the ${ACC}.`, `Kuch load karke ${ACC} mein rakho.`);
  if (/^Sta/.test(name)) return L(`Store the ${ACC} somewhere.`, `${ACC} ko kahin store karo.`);
  if (/^Jump/.test(name)) return 'Conditional/unconditional jump.';
  if (/^Call/.test(name)) return 'Function call.';
  if (/^Test/.test(name)) return `Comparison → ${ACC} = true/false.`;
  if (/^Create/.test(name)) return L('Create a new object/context/closure.', 'Naya object/context/closure banao.');
  if (/^Throw/.test(name)) return L('A check that throws an error.', 'Error throw karne wala check.');
  return L('The cheat-sheet has no short note for this opcode yet.', 'Is opcode ka short note abhi cheat-sheet mein nahi hai.');
}

export function familyOf(base) {
  if (/^(Get|Set|Define|StaInArray|DeleteProperty|LdaNamed|LdaKeyed|StaNamed|StaKeyed)/.test(base)) return 'prop';
  if (/^(Call|Construct|InvokeIntrinsic|Return|GetSuperConstructor)/.test(base)) return 'call';
  if (/^(Jump|SwitchOn)/.test(base)) return 'jump';
  if (/^(Test|Add|Sub|Mul|Div|Mod|Exp|Bitwise|Shift|Inc|Dec|Negate|LogicalNot|ToBooleanLogicalNot|TypeOf|To)/.test(base)) return 'op';
  if (/^(Create|CloneObject)/.test(base)) return 'create';
  if (/^(Throw|ReThrow|SetPendingMessage)/.test(base)) return 'throw';
  return 'load';
}

/**
 * Human explanation of each operand, resolving a0/a1 → parameter names and [n] → constant pool values.
 * @param {{opcode:string, operands:string[], jumpTarget?:number}} ins
 * @param {{constantPool?:Array<{index:number,kind:string,value:string}>, params?:string[]}} ctx
 */
export function explainOperands(ins, ctx = {}) {
  const info = opcodeInfo(ins.opcode);
  const roles = info.roles || [];
  const out = [];
  let ri = 0;
  for (let i = 0; i < ins.operands.length; i++) {
    const raw = ins.operands[i];
    let role = roles[ri] ?? null;
    // a "regList" + "count" pair is printed as one token "r1-r3"
    if (role === 'regList' && roles[ri + 1] === 'count') ri++;
    ri++;
    out.push({ raw, role, text: operandText(raw, role, ctx, ins) });
  }
  return out;
}

function operandText(raw, role, ctx, ins) {
  let m;
  if ((m = /^a(\d+)$/.exec(raw))) {
    const p = ctx.params?.[Number(m[1])];
    return `argument ${m[1]}${p ? ` = parameter \`${p}\`` : ''}`;
  }
  if ((m = /^r(\d+)-r(\d+)$/.exec(raw))) return `registers r${m[1]}…r${m[2]} (${Number(m[2]) - Number(m[1]) + 1} values, e.g. call args)`;
  if ((m = /^r(\d+)$/.exec(raw))) return `register r${m[1]} (local / temporary)`;
  if (raw === '<this>') return '`this` (receiver)';
  if (raw === '<context>') return 'current context register';
  if (raw === '<closure>' || raw === '<function>') return 'current function (closure)';
  if ((m = /^\[(-?\d+)\]$/.exec(raw))) {
    const n = Number(m[1]);
    if (role === 'name' || role === 'const') {
      const c = ctx.constantPool?.find((e) => e.index === n);
      return `constant pool[${n}]${c ? ` = ${c.kind}${c.value ? ` "${c.value}"` : ''}` : ''}`;
    }
    if (role === 'slot') return L(`feedback slot ${n} (IC/type feedback is stored here)`, `feedback slot ${n} (yahan IC/type feedback store hota hai)`);
    if (role === 'jump') return `jump offset ${n}${ins.jumpTarget != null ? ` → bytecode @${ins.jumpTarget}` : ''}`;
    if (role === 'imm') return `immediate ${n}`;
    if (role === 'ctx') return `context slot ${n}`;
    if (role === 'depth') return L(`context depth ${n} (how many scopes up)`, `context depth ${n} (kitne scopes upar)`);
    return `${ROLE_TEXT[role] || 'index'} ${n}`;
  }
  if ((m = /^#(\d+)$/.exec(raw))) return `flags #${m[1]}`;
  return role ? ROLE_TEXT[role] || raw : raw;
}
