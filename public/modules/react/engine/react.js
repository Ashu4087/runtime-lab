// mini-React "react" package: elements, createElement (JSX target), context, memo, lazy, symbols.
// Hooks live in the reconciler (they need the currently rendering fiber) and are wired in runtime.js.
import {
  REACT_ELEMENT_TYPE, REACT_FRAGMENT_TYPE, REACT_PROVIDER_TYPE, REACT_CONTEXT_TYPE, REACT_CONSUMER_TYPE,
  REACT_MEMO_TYPE, REACT_LAZY_TYPE, REACT_SUSPENSE_TYPE, REACT_STRICT_MODE_TYPE,
} from './constants.js';

const hasOwn = Object.prototype.hasOwnProperty;
const RESERVED = { key: true, ref: true, __self: true, __source: true };

/**
 * React.createElement(type, config, ...children) — exactly like React's classic runtime.
 * `meta` (internal) carries the JSX source line + owner name for the visualizer.
 */
export function createElementWithMeta(meta, type, config, children) {
  const props = {};
  let key = null;
  let ref = null;
  if (config != null) {
    if (config.ref !== undefined) ref = config.ref;
    if (config.key !== undefined) key = '' + config.key;
    for (const propName in config) {
      if (hasOwn.call(config, propName) && !RESERVED[propName]) props[propName] = config[propName];
    }
  }
  if (children.length === 1) props.children = children[0];
  else if (children.length > 1) props.children = children;
  if (type && type.defaultProps) {
    for (const propName in type.defaultProps) if (props[propName] === undefined) props[propName] = type.defaultProps[propName];
  }
  const element = { $$typeof: REACT_ELEMENT_TYPE, type, key, ref, props, _owner: meta?.owner ?? null, _line: meta?.line ?? null };
  return element;
}

export function createElement(type, config, ...children) {
  return createElementWithMeta(null, type, config, children);
}

export function isValidElement(object) {
  return typeof object === 'object' && object !== null && object.$$typeof === REACT_ELEMENT_TYPE;
}

export function cloneElement(element, config, ...children) {
  if (!isValidElement(element)) throw new Error(`The argument must be a React element, but you passed ${element}.`);
  const props = { ...element.props };
  let key = element.key;
  let ref = element.ref;
  if (config != null) {
    if (config.ref !== undefined) ref = config.ref;
    if (config.key !== undefined) key = '' + config.key;
    for (const p in config) if (hasOwn.call(config, p) && !RESERVED[p]) props[p] = config[p];
  }
  if (children.length === 1) props.children = children[0];
  else if (children.length > 1) props.children = children;
  return { ...element, key, ref, props };
}

export function createContext(defaultValue) {
  const context = {
    $$typeof: REACT_CONTEXT_TYPE,
    _currentValue: defaultValue,
    _defaultValue: defaultValue,
    Provider: null,
    Consumer: null,
    displayName: undefined,
  };
  context.Provider = { $$typeof: REACT_PROVIDER_TYPE, _context: context };
  context.Consumer = { $$typeof: REACT_CONSUMER_TYPE, _context: context };
  return context;
}

export function memo(type, compare) {
  if (typeof type !== 'function') {
    throw new Error(`memo: The first argument must be a component. Instead received: ${type === null ? 'null' : typeof type}`);
  }
  const elementType = { $$typeof: REACT_MEMO_TYPE, type, compare: compare === undefined ? null : compare };
  return elementType;
}

const Uninitialized = -1;
const Pending = 0;
const Resolved = 1;
const Rejected = 2;
function lazyInitializer(payload) {
  if (payload._status === Uninitialized) {
    const ctor = payload._result;
    const thenable = ctor();
    thenable.then(
      (moduleObject) => {
        if (payload._status === Pending || payload._status === Uninitialized) {
          payload._status = Resolved;
          payload._result = moduleObject;
        }
      },
      (error) => {
        if (payload._status === Pending || payload._status === Uninitialized) {
          payload._status = Rejected;
          payload._result = error;
        }
      }
    );
    if (payload._status === Uninitialized) {
      payload._status = Pending;
      payload._result = thenable;
    }
  }
  if (payload._status === Resolved) {
    const moduleObject = payload._result;
    return moduleObject && 'default' in moduleObject ? moduleObject.default : moduleObject;
  }
  throw payload._result;
}
export function lazy(ctor) {
  return { $$typeof: REACT_LAZY_TYPE, _payload: { _status: Uninitialized, _result: ctor }, _init: lazyInitializer };
}

export const Fragment = REACT_FRAGMENT_TYPE;
export const Suspense = REACT_SUSPENSE_TYPE;
export const StrictMode = REACT_STRICT_MODE_TYPE;

export const Children = {
  toArray(children) {
    const out = [];
    const walk = (c) => {
      if (c == null || typeof c === 'boolean') return;
      if (Array.isArray(c)) c.forEach(walk);
      else out.push(c);
    };
    walk(children);
    return out;
  },
  map(children, fn) {
    return Children.toArray(children).map(fn);
  },
  forEach(children, fn) {
    Children.toArray(children).forEach(fn);
  },
  count(children) {
    return Children.toArray(children).length;
  },
  only(children) {
    if (!isValidElement(children)) throw new Error('React.Children.only expected to receive a single React element child.');
    return children;
  },
};
