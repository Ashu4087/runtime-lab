// Runtime Lab — Ignition bytecode cheat-sheet (Hinglish). DOM-free.
// Names follow V8 12.x/13.x (Node 22/24). Old names (Node 18, V8 10.2) are aliased.
// Operand roles mirror src/interpreter/bytecodes.h: reg, regOut, regList, count, name/const (constant pool index),
// slot (feedback vector slot), imm (immediate), flag, ctx (context slot index), depth, jump, runtime, intrinsic.

const ACC = '**accumulator**';

/** opcode → [description, operand roles] */
export const OPCODES = {
  // ---- loads into the accumulator
  LdaZero: [`${ACC} = 0 (Smi zero).`, []],
  LdaSmi: [`${ACC} = chhota integer (Smi) jo seedha bytecode mein encoded hai.`, ['imm']],
  LdaUndefined: [`${ACC} = undefined.`, []],
  LdaNull: [`${ACC} = null.`, []],
  LdaTheHole: [`${ACC} = "the hole" (TDZ / empty slot ka internal marker).`, []],
  LdaTrue: [`${ACC} = true.`, []],
  LdaFalse: [`${ACC} = false.`, []],
  LdaConstant: [`${ACC} = constant pool ki entry (string, number, function info…).`, ['const']],
  LdaGlobal: [`Global variable load (e.g. \`console\`) → ${ACC}. Feedback slot global property cell cache karta hai.`, ['name', 'slot']],
  LdaGlobalInsideTypeof: [`\`typeof x\` ke andar global load (missing global pe ReferenceError nahi).`, ['name', 'slot']],
  StaGlobal: [`${ACC} ko global variable mein store.`, ['name', 'slot']],
  LdaContextSlot: [`Closure context (outer scope) ke slot se value → ${ACC}.`, ['reg', 'ctx', 'depth']],
  LdaImmutableContextSlot: [`Outer scope ka **const/immutable** variable → ${ACC}.`, ['reg', 'ctx', 'depth']],
  LdaCurrentContextSlot: [`Current function context ke slot se load (captured variable).`, ['ctx']],
  LdaImmutableCurrentContextSlot: [`Current context ka immutable slot load — closure mein captured parameter/const.`, ['ctx']],
  StaContextSlot: [`${ACC} → outer context slot (captured variable likhna).`, ['reg', 'ctx', 'depth']],
  StaCurrentContextSlot: [`${ACC} → current context slot. Jo variable kisi closure ne capture kiya hai woh register mein nahi, **context** mein rehta hai.`, ['ctx']],
  LdaLookupSlot: [`Dynamic scope lookup (eval/with) — slow path.`, ['name']],
  Ldar: [`Register → ${ACC} ("Load accumulator from register").`, ['reg']],
  Star: [`${ACC} → register ("Store accumulator to register").`, ['regOut']],
  Mov: [`Register se register copy (accumulator untouched).`, ['reg', 'regOut']],
  PushContext: [`Naya context (scope) push; purana context register mein save.`, ['regOut']],
  PopContext: [`Saved context wapas restore (scope khatam).`, ['reg']],

  // ---- property access (inline caches!)
  GetNamedProperty: [`\`obj.name\` load → ${ACC}. **Inline cache**: feedback slot mein receiver ke Maps record hote hain (mono/poly/mega).`, ['reg', 'name', 'slot']],
  GetNamedPropertyFromSuper: [`\`super.name\` load.`, ['reg', 'name', 'slot']],
  GetKeyedProperty: [`\`obj[key]\` load (key ${ACC} mein) → ${ACC}. Keyed IC: Maps + elements kind feedback.`, ['reg', 'slot']],
  SetNamedProperty: [`\`obj.name = ${'acc'}\` store. Store IC map transition bhi cache karta hai.`, ['reg', 'name', 'slot']],
  DefineNamedOwnProperty: [`Object literal / class field mein **own** property define (setter call nahi hota).`, ['reg', 'name', 'slot']],
  SetKeyedProperty: [`\`obj[key] = acc\` store (keyed IC; elements kind transition ho sakta hai).`, ['reg', 'reg', 'slot']],
  DefineKeyedOwnProperty: [`Computed key ke saath own property define.`, ['reg', 'reg', 'flag', 'slot']],
  StaInArrayLiteral: [`Array literal ke element ko store.`, ['reg', 'reg', 'slot']],
  DefineKeyedOwnPropertyInLiteral: [`Literal mein computed key define.`, ['reg', 'reg', 'flag', 'slot']],
  DeletePropertyStrict: [`\`delete obj[key]\` (strict). Object dictionary mode mein ja sakta hai!`, ['reg']],
  DeletePropertySloppy: [`\`delete obj[key]\` (sloppy). Object dictionary mode mein ja sakta hai!`, ['reg']],

  // ---- arithmetic (feedback slot = type feedback for TurboFan)
  Add: [`${ACC} = reg + ${ACC}. Feedback slot operand types record karta hai (SignedSmall/Number/String/Any).`, ['reg', 'slot']],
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
  AddSmi: [`${ACC} = ${ACC} + chhota constant (immediate) — e.g. \`x + 1\`.`, ['imm', 'slot']],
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
  Inc: [`${ACC}++ (e.g. \`i++\`), feedback ke saath.`, ['slot']],
  Dec: [`${ACC}-- , feedback ke saath.`, ['slot']],
  Negate: [`${ACC} = −${ACC}.`, ['slot']],
  BitwiseNot: [`${ACC} = ~${ACC}.`, ['slot']],
  ToBooleanLogicalNot: [`${ACC} = !${ACC} (pehle ToBoolean).`, []],
  LogicalNot: [`${ACC} = !${ACC} (already boolean).`, []],
  TypeOf: [`${ACC} = typeof ${ACC}.`, ['slot']],

  // ---- comparisons
  TestEqual: [`${ACC} = (reg == ${ACC}). Compare feedback record hota hai.`, ['reg', 'slot']],
  TestEqualStrict: [`${ACC} = (reg === ${ACC}).`, ['reg', 'slot']],
  TestLessThan: [`${ACC} = (reg < ${ACC}). Loop conditions mein common.`, ['reg', 'slot']],
  TestGreaterThan: [`${ACC} = (reg > ${ACC}).`, ['reg', 'slot']],
  TestLessThanOrEqual: [`${ACC} = (reg <= ${ACC}).`, ['reg', 'slot']],
  TestGreaterThanOrEqual: [`${ACC} = (reg >= ${ACC}).`, ['reg', 'slot']],
  TestReferenceEqual: [`${ACC} = (reg === ${ACC}) pointer comparison (no feedback).`, ['reg']],
  TestInstanceOf: [`${ACC} = reg instanceof ${ACC}.`, ['reg', 'slot']],
  TestIn: [`${ACC} = reg in ${ACC}.`, ['reg', 'slot']],
  TestUndetectable: [`${ACC} == null check (document.all wala edge case bhi).`, []],
  TestNull: [`${ACC} === null?`, []],
  TestUndefined: [`${ACC} === undefined?`, []],
  TestTypeOf: [`\`typeof x === '...'\` ka fused check.`, ['flag']],

  // ---- conversions
  ToName: [`${ACC} ko property key (string/symbol) mein convert.`, []],
  ToNumber: [`${ACC} = ToNumber(${ACC}).`, ['slot']],
  ToNumeric: [`${ACC} = ToNumeric(${ACC}) (number ya BigInt) — e.g. \`x++\` se pehle.`, ['slot']],
  ToObject: [`${ACC} ko object mein convert, register mein.`, ['regOut']],
  ToString: [`${ACC} = ToString(${ACC}) — template literals mein.`, []],
  ToBoolean: [`${ACC} = ToBoolean(${ACC}).`, []],

  // ---- literals & closures
  CreateRegExpLiteral: [`RegExp literal object banao.`, ['const', 'slot', 'flag']],
  CreateArrayLiteral: [`Array literal **boilerplate** se clone — elements kind boilerplate se aata hai.`, ['const', 'slot', 'flag']],
  CreateArrayFromIterable: [`Spread \`[...it]\` se array.`, []],
  CreateEmptyArrayLiteral: [`\`[]\` — empty array (PACKED_SMI_ELEMENTS).`, ['slot']],
  CreateObjectLiteral: [`Object literal **boilerplate** se fast clone — same literal = same Map (hidden class).`, ['const', 'slot', 'flag']],
  CreateEmptyObjectLiteral: [`\`{}\` — Object function ka initial Map (4 in-object slots).`, []],
  CloneObject: [`Object spread \`{...obj}\`.`, ['reg', 'flag', 'slot']],
  CreateClosure: [`Inner function ke **SharedFunctionInfo** se naya closure (JSFunction) banao — current context capture hota hai. Body abhi lazy hai!`, ['const', 'slot', 'flag']],
  CreateBlockContext: [`Block scope ke liye context (closures ne let/const capture kiye ho).`, ['const']],
  CreateCatchContext: [`catch (e) ke liye context.`, ['reg', 'const']],
  CreateFunctionContext: [`Function ka context banao — jo variables closures capture karte hain woh yahan jaate hain (registers mein nahi).`, ['const', 'count']],
  CreateEvalContext: [`eval ke liye context.`, ['const', 'count']],
  CreateWithContext: [`with statement ka context.`, ['reg', 'const']],
  CreateMappedArguments: [`Sloppy-mode **\`arguments\`** object (params se mapped/aliased) banao — thoda costly.`, []],
  CreateUnmappedArguments: [`Strict-mode \`arguments\` object (unmapped).`, []],
  CreateRestParameter: [`\`...rest\` array banao.`, []],

  // ---- control flow
  Jump: [`Unconditional jump (aage).`, ['jump']],
  JumpConstant: [`Jump (offset constant pool mein).`, ['const']],
  JumpLoop: [`Loop ka **back-edge** (peeche jump). Yahan interrupt/stack check + **tiering budget** ghatta hai — hot loops yahin se **OSR** trigger karte hain.`, ['jump', 'imm', 'slot']],
  JumpIfTrue: [`${ACC} true hai toh jump.`, ['jump']],
  JumpIfFalse: [`${ACC} false hai toh jump (if/loop condition fail).`, ['jump']],
  JumpIfToBooleanTrue: [`ToBoolean(${ACC}) true → jump.`, ['jump']],
  JumpIfToBooleanFalse: [`ToBoolean(${ACC}) false → jump.`, ['jump']],
  JumpIfNull: [`${ACC} === null → jump.`, ['jump']],
  JumpIfNotNull: [`${ACC} !== null → jump.`, ['jump']],
  JumpIfUndefined: [`${ACC} === undefined → jump.`, ['jump']],
  JumpIfNotUndefined: [`${ACC} !== undefined → jump.`, ['jump']],
  JumpIfUndefinedOrNull: [`${ACC} null/undefined → jump (\`??\`, \`?.\`).`, ['jump']],
  JumpIfJSReceiver: [`${ACC} object hai → jump.`, ['jump']],
  JumpIfForInDone: [`for-in khatam → jump.`, ['jump', 'reg', 'reg']],
  SwitchOnSmiNoFeedback: [`Jump table (switch / generators).`, ['const', 'count', 'imm']],
  SwitchOnGeneratorState: [`Generator resume pe sahi jagah jump.`, ['reg', 'const', 'count']],

  // ---- calls
  CallProperty: [`Method call \`obj.f(...)\` — receiver + args register list. Call IC target function record karta hai.`, ['reg', 'regList', 'count', 'slot']],
  CallProperty0: [`Method call, 0 args: callee, receiver.`, ['reg', 'reg', 'slot']],
  CallProperty1: [`Method call, 1 arg: callee, receiver, arg1 — e.g. \`console.log(x)\`.`, ['reg', 'reg', 'reg', 'slot']],
  CallProperty2: [`Method call, 2 args.`, ['reg', 'reg', 'reg', 'reg', 'slot']],
  CallUndefinedReceiver: [`Plain function call \`f(...)\` (this = undefined).`, ['reg', 'regList', 'count', 'slot']],
  CallUndefinedReceiver0: [`Plain call \`f()\`.`, ['reg', 'slot']],
  CallUndefinedReceiver1: [`Plain call \`f(a)\`.`, ['reg', 'reg', 'slot']],
  CallUndefinedReceiver2: [`Plain call \`f(a, b)\`.`, ['reg', 'reg', 'reg', 'slot']],
  CallAnyReceiver: [`Call jahan receiver kuch bhi ho sakta hai.`, ['reg', 'regList', 'count', 'slot']],
  CallWithSpread: [`\`f(...args)\` call.`, ['reg', 'regList', 'count', 'slot']],
  CallRuntime: [`V8 ke C++ **runtime function** ko call (slow path / internals).`, ['runtime', 'regList', 'count']],
  CallRuntimeForPair: [`Runtime call jo 2 values return kare.`, ['runtime', 'regList', 'count', 'regOut']],
  CallJSRuntime: [`V8 ka JS-implemented builtin call.`, ['const', 'regList', 'count']],
  InvokeIntrinsic: [`V8 intrinsic (inline-able helper) call.`, ['intrinsic', 'regList', 'count']],
  Construct: [`\`new F(...)\` — constructor + args; new.target ${ACC} mein. Construct feedback bhi record hota hai.`, ['reg', 'regList', 'count', 'slot']],
  ConstructWithSpread: [`\`new F(...args)\`.`, ['reg', 'regList', 'count', 'slot']],
  ConstructForwardAllArgs: [`Derived constructor mein \`super(...arguments)\`.`, ['reg', 'slot']],
  GetSuperConstructor: [`Parent class constructor nikaalo.`, ['regOut']],
  Return: [`Function se ${ACC} return karo. (Yahan bhi interrupt budget check hota hai.)`, []],
  Throw: [`${ACC} ko throw karo → handler table dekh ke catch block pe jump.`, []],
  ReThrow: [`Exception dobara throw (finally ke baad).`, []],
  SetPendingMessage: [`Pending exception message save/restore (try/catch/finally bookkeeping).`, []],
  ThrowReferenceErrorIfHole: [`${ACC} "hole" hai toh ReferenceError — **TDZ** check (let/const initialize hone se pehle use).`, ['name']],
  ThrowSuperNotCalledIfHole: [`super() call nahi hua → ReferenceError.`, []],
  ThrowSuperAlreadyCalledIfNotHole: [`super() do baar call → error.`, []],
  ThrowIfNotSuperConstructor: [`extends target constructor nahi hai → TypeError.`, ['reg']],

  // ---- iteration / generators / misc
  GetIterator: [`\`obj[Symbol.iterator]()\` call (for-of / spread).`, ['reg', 'slot', 'slot']],
  ForInEnumerate: [`for-in ke liye keys enumerate (enum cache use ho sakta hai).`, ['reg']],
  ForInPrepare: [`for-in state setup.`, ['regOut', 'slot']],
  ForInNext: [`Next for-in key.`, ['reg', 'reg', 'regList', 'slot']],
  ForInStep: [`for-in index++.`, ['reg']],
  SuspendGenerator: [`Generator/async function suspend (yield/await).`, ['reg', 'regList', 'count', 'imm']],
  ResumeGenerator: [`Generator resume → registers restore.`, ['reg', 'regList', 'count']],
  Debugger: [`\`debugger\` statement.`, []],
  IncBlockCounter: [`Code coverage counter.`, ['imm']],
  Abort: [`Internal abort (should never happen).`, ['imm']],
  Illegal: [`Invalid bytecode.`, []],
  Nop: [`Kuch nahi.`, []],
  StackCheck: [`Stack overflow / interrupt check (purane V8 mein; naye V8 mein JumpLoop/function entry mein merged).`, []],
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
  let text = e ? e[0] : genericText(b.base);
  if (b.shortReg) text = `Short form: \`Star ${b.shortReg}\` — ${ACC} → register ${b.shortReg}. (Frequently-used registers ke liye 1-byte opcode)`;
  if (b.prefix) text += ` _(.${b.prefix} prefix: operands ${b.prefix === 'Wide' ? '16' : '32'}-bit hain kyunki value badi thi)_`;
  if (b.alias) text += ` _(V8 ke naye versions mein naam: ${b.base})_`;
  return { ...b, text, roles: e ? e[1] : null, family: familyOf(b.base) };
}

function genericText(name) {
  if (/^Lda/.test(name)) return `Kuch load karke ${ACC} mein rakho.`;
  if (/^Sta/.test(name)) return `${ACC} ko kahin store karo.`;
  if (/^Jump/.test(name)) return 'Conditional/unconditional jump.';
  if (/^Call/.test(name)) return 'Function call.';
  if (/^Test/.test(name)) return `Comparison → ${ACC} = true/false.`;
  if (/^Create/.test(name)) return 'Naya object/context/closure banao.';
  if (/^Throw/.test(name)) return 'Error throw karne wala check.';
  return 'Is opcode ka short note abhi cheat-sheet mein nahi hai.';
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
    if (role === 'slot') return `feedback slot ${n} (yahan IC/type feedback store hota hai)`;
    if (role === 'jump') return `jump offset ${n}${ins.jumpTarget != null ? ` → bytecode @${ins.jumpTarget}` : ''}`;
    if (role === 'imm') return `immediate ${n}`;
    if (role === 'ctx') return `context slot ${n}`;
    if (role === 'depth') return `context depth ${n} (kitne scopes upar)`;
    return `${ROLE_TEXT[role] || 'index'} ${n}`;
  }
  if ((m = /^#(\d+)$/.exec(raw))) return `flags #${m[1]}`;
  return role ? ROLE_TEXT[role] || raw : raw;
}
