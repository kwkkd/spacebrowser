import type { Tab } from '../spaces';
import { CdpSession, ToolError, delay } from './cdp';
import {
  clickFrameElement,
  fillFrameElement,
  focusFrameElement,
  hoverFrameElement,
  scrollFrameElement,
  selectFrameOption,
} from './frames';

export interface Target {
  ref?: string;
  selector?: string;
  text?: string;
}

export type ResolvedTarget =
  | { kind: 'cdp'; backendNodeId: number; frameId?: string; label: string }
  | { kind: 'frame'; frameTreeNodeId: number; refAttr: string; label: string };

export interface ClickOptions {
  button?: 'left' | 'right' | 'middle';
  clickCount?: number;
  modifiers?: number;
  delayMs?: number;
}

const FINDER = `(selector, text) => {
  const norm = (value) => (value || '').replace(/\\s+/g, ' ').trim();
  const deepQuery = (root, sel) => {
    const found = root.querySelector(sel);
    if (found) return found;
    const nodes = root.querySelectorAll('*');
    for (const node of nodes) {
      if (node.shadowRoot) {
        const inner = deepQuery(node.shadowRoot, sel);
        if (inner) return inner;
      }
    }
    return null;
  };
  const deepAll = (root, out) => {
    for (const node of root.querySelectorAll('*')) {
      out.push(node);
      if (node.shadowRoot) deepAll(node.shadowRoot, out);
    }
    return out;
  };
  if (selector) return deepQuery(document, selector);
  const interactive = deepAll(document, []).filter((el) => {
    const tag = el.tagName?.toLowerCase();
    return tag === 'a' || tag === 'button' || tag === 'input' || tag === 'textarea' ||
      tag === 'select' || tag === 'summary' || tag === 'label' ||
      el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link' ||
      el.getAttribute('role') === 'menuitem' || el.getAttribute('role') === 'tab' ||
      el.getAttribute('role') === 'option' || el.isContentEditable ||
      el.hasAttribute('onclick');
  });
  const label = (el) => norm(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title'));
  const wanted = norm(text);
  return interactive.find((el) => label(el) === wanted) ||
    interactive.find((el) => label(el).includes(wanted)) ||
    interactive.find((el) => norm(el.textContent) === wanted) ||
    null;
}`;

export async function resolveTarget(tab: Tab, target: Target): Promise<ResolvedTarget> {
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();

  if (target.ref) {
    const ref = target.ref.replace(/^@/, '');
    const entry = tab.refs.get(ref);
    if (!entry) {
      throw new ToolError(
        `Unknown ref "${ref}". Refs expire after navigation or a new snapshot — take a fresh snapshot.`,
        'unknown_ref',
      );
    }
    if (entry.generation !== tab.generation) {
      throw new ToolError(
        `Ref "${ref}" is stale. Take a new snapshot and use the new refs.`,
        'stale_ref',
      );
    }
    if (entry.kind === 'frame') {
      return {
        kind: 'frame',
        frameTreeNodeId: entry.frameTreeNodeId,
        refAttr: entry.refAttr,
        label: entry.name,
      };
    }
    return {
      kind: 'cdp',
      backendNodeId: entry.backendNodeId,
      frameId: entry.frameId,
      label: entry.name,
    };
  }

  if (!target.selector && !target.text) {
    throw new ToolError('Provide one of ref, selector, or text.', 'missing_target');
  }

  const expression = `(${FINDER})(${JSON.stringify(target.selector ?? null)}, ${JSON.stringify(
    target.text ?? null,
  )})`;
  const found = await cdp.send<{
    result: { objectId?: string; subtype?: string; description?: string };
    exceptionDetails?: { text?: string };
  }>('Runtime.evaluate', { expression, returnByValue: false });

  if (!found.result?.objectId || found.result.subtype === 'null') {
    throw new ToolError(
      target.selector ? `No element matches selector "${target.selector}".` : `No element matches text "${target.text}".`,
      'element_not_found',
    );
  }

  const described = await cdp.send<{ node: { backendNodeId: number; frameId?: string; nodeName?: string } }>(
    'DOM.describeNode',
    { objectId: found.result.objectId, depth: 0 },
  );
  return {
    kind: 'cdp',
    backendNodeId: described.node.backendNodeId,
    frameId: described.node.frameId,
    label: target.selector || target.text || 'element',
  };
}

async function getFrameParents(cdp: CdpSession): Promise<Map<string, string>> {
  const parents = new Map<string, string>();
  const { frameTree } = await cdp.send<{
    frameTree: { frame: { id: string }; childFrames?: unknown[] };
  }>('Page.getFrameTree');
  const walk = (tree: { frame: { id: string }; childFrames?: unknown[] }) => {
    for (const child of tree.childFrames ?? []) {
      const node = child as { frame: { id: string }; childFrames?: unknown[] };
      parents.set(node.frame.id, tree.frame.id);
      walk(node);
    }
  };
  walk(frameTree);
  return parents;
}

async function frameOffset(
  cdp: CdpSession,
  frameId: string | undefined,
  mainFrameId: string,
): Promise<{ x: number; y: number }> {
  const offset = { x: 0, y: 0 };
  if (!frameId || !mainFrameId || frameId === mainFrameId) return offset;
  const parents = await getFrameParents(cdp);
  let current: string | undefined = frameId;
  let guard = 0;
  while (current && current !== mainFrameId && guard < 12) {
    guard += 1;
    const parent = parents.get(current);
    if (!parent) break;
    try {
      const owner = await cdp.send<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: current });
      const { quads } = await cdp.send<{ quads: number[][] }>('DOM.getContentQuads', {
        backendNodeId: owner.backendNodeId,
      });
      if (quads?.length) {
        const quad = quads[0];
        offset.x += Math.min(quad[0], quad[2], quad[4], quad[6]);
        offset.y += Math.min(quad[1], quad[3], quad[5], quad[7]);
      }
    } catch {
      break;
    }
    current = parent;
  }
  return offset;
}

async function getMainFrameId(cdp: CdpSession): Promise<string> {
  try {
    const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    return frameTree.frame.id;
  } catch {
    return '';
  }
}

async function scrollAncestorsIntoView(cdp: CdpSession, frameId: string | undefined): Promise<void> {
  if (!frameId) return;
  const main = await getMainFrameId(cdp);
  const parents = await getFrameParents(cdp);
  let current: string | undefined = frameId;
  let guard = 0;
  while (current && current !== main && guard < 12) {
    guard += 1;
    try {
      const owner = await cdp.send<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: current });
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: owner.backendNodeId });
    } catch {
      break;
    }
    current = parents.get(current);
  }
}

async function elementPoint(
  cdp: CdpSession,
  backendNodeId: number,
  frameId: string | undefined,
): Promise<{ x: number; y: number; width: number; height: number }> {
  try {
    await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
  } catch {
    // Element may already be in view or inside a detached frame.
  }
  await delay(60);

  const { quads } = await cdp.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId });
  if (!quads || quads.length === 0) {
    throw new ToolError('The element has no visible box (it may be hidden or zero-sized).', 'no_box');
  }
  const quad = quads[0];
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  const offset = await frameOffset(cdp, frameId, await getMainFrameId(cdp));
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2 + offset.x,
    y: (Math.min(...ys) + Math.max(...ys)) / 2 + offset.y,
    width,
    height,
  };
}

export async function clickTarget(
  tab: Tab,
  target: Target,
  options: ClickOptions = {},
): Promise<{ x: number; y: number; label: string }> {
  const cdp = CdpSession.for(tab.view.webContents);
  const resolved = await resolveTarget(tab, target);
  if (resolved.kind === 'frame') {
    await clickFrameElement(tab, resolved.frameTreeNodeId, resolved.refAttr, options.clickCount ?? 1);
    await delay(options.delayMs ?? 350);
    return { x: 0, y: 0, label: resolved.label };
  }
  if (!(tab.isShown?.() ?? true)) {
    const objectId = await resolveObject(cdp, resolved.backendNodeId);
    await callOn(
      cdp,
      objectId,
      `function () {
        this.scrollIntoView({ block: 'center', inline: 'center' });
        if (typeof this.focus === 'function') this.focus();
        this.click();
        return true;
      }`,
    );
    await delay(options.delayMs ?? 350);
    return { x: 0, y: 0, label: resolved.label };
  }
  tab.view.webContents.focus();
  await cdp.send('Page.bringToFront').catch(() => undefined);
  let point = await elementPoint(cdp, resolved.backendNodeId, resolved.frameId);
  const metrics = await cdp.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
    'Page.getLayoutMetrics',
  );
  const viewport = metrics.cssLayoutViewport;
  if (point.x < 0 || point.y < 0 || point.x > viewport.clientWidth || point.y > viewport.clientHeight) {
    await scrollAncestorsIntoView(cdp, resolved.frameId);
    point = await elementPoint(cdp, resolved.backendNodeId, resolved.frameId);
  }

  const button = options.button ?? 'left';
  const clickCount = options.clickCount ?? 1;
  const modifiers = options.modifiers ?? 0;
  const wc = tab.view.webContents;
  const modifierList: Array<'alt' | 'control' | 'meta' | 'shift'> = [];
  if (modifiers & 1) modifierList.push('alt');
  if (modifiers & 2) modifierList.push('control');
  if (modifiers & 4) modifierList.push('meta');
  if (modifiers & 8) modifierList.push('shift');
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y), modifiers: modifierList });
  wc.sendInputEvent({
    type: 'mouseDown',
    x: Math.round(point.x),
    y: Math.round(point.y),
    button,
    clickCount,
    modifiers: modifierList,
  });
  wc.sendInputEvent({
    type: 'mouseUp',
    x: Math.round(point.x),
    y: Math.round(point.y),
    button,
    clickCount,
    modifiers: modifierList,
  });
  await delay(options.delayMs ?? 350);
  return { x: Math.round(point.x), y: Math.round(point.y), label: resolved.label };
}

async function resolveObject(cdp: CdpSession, backendNodeId: number): Promise<string> {
  const { object } = await cdp.send<{ object: { objectId: string } }>('DOM.resolveNode', {
    backendNodeId,
  });
  return object.objectId;
}

async function callOn(
  cdp: CdpSession,
  objectId: string,
  functionDeclaration: string,
  args: unknown[] = [],
): Promise<unknown> {
  const result = await cdp.send<{
    result: { value?: unknown };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration,
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new ToolError(
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Page script failed',
      'page_script_error',
    );
  }
  return result.result?.value;
}

const FOCUS_AND_SELECT = `function () {
  this.scrollIntoView({ block: 'center', inline: 'center' });
  this.focus();
  if (typeof this.select === 'function') {
    this.select();
  } else if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}`;

export async function fillTarget(
  tab: Tab,
  target: Target,
  value: string,
  submit = false,
): Promise<{ label: string; value: string }> {
  const cdp = CdpSession.for(tab.view.webContents);
  const resolved = await resolveTarget(tab, target);
  if (resolved.kind === 'frame') {
    const current = await fillFrameElement(tab, resolved.frameTreeNodeId, resolved.refAttr, value, submit);
    await delay(submit ? 300 : 80);
    return { label: resolved.label, value: current };
  }
  if (!(tab.isShown?.() ?? true)) {
    const hiddenObject = await resolveObject(cdp, resolved.backendNodeId);
    const filled = await callOn(
      cdp,
      hiddenObject,
      `function (value, submit) {
        this.scrollIntoView({ block: 'center' });
        this.focus();
        if (this.isContentEditable) {
          this.innerText = value;
        } else {
          const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
          if (setter) setter.call(this, value); else this.value = value;
        }
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
        if (submit && this.form && typeof this.form.requestSubmit === 'function') this.form.requestSubmit();
        return this.isContentEditable ? this.innerText : (this.value ?? '');
      }`,
      [value, submit],
    );
    await delay(submit ? 300 : 80);
    return { label: resolved.label, value: String(filled ?? '') };
  }
  const objectId = await resolveObject(cdp, resolved.backendNodeId);
  await callOn(cdp, objectId, FOCUS_AND_SELECT);
  await cdp.send('Input.insertText', { text: value });
  await delay(80);
  const current = await callOn(
    cdp,
    objectId,
    `function () { return this.isContentEditable ? this.innerText : (this.value ?? ''); }`,
  );
  if (submit) {
    await pressKey(tab, 'Enter');
    await delay(300);
  }
  return { label: resolved.label, value: String(current ?? '') };
}

export async function typeIntoFocused(tab: Tab, text: string): Promise<void> {
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();
  if (!(tab.isShown?.() ?? true)) {
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.activeElement;
        if (!el || el === document.body) throw new Error('No focused element to type into');
        if (el.isContentEditable) {
          el.innerText = (el.innerText || '') + ${JSON.stringify(text)};
        } else {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
          if (setter) setter.call(el, (el.value || '') + ${JSON.stringify(text)}); else el.value = (el.value || '') + ${JSON.stringify(text)};
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
    });
    return;
  }
  await cdp.send('Input.insertText', { text });
}

export async function focusTarget(tab: Tab, target: Target): Promise<void> {
  const cdp = CdpSession.for(tab.view.webContents);
  const resolved = await resolveTarget(tab, target);
  if (resolved.kind === 'frame') {
    await focusFrameElement(tab, resolved.frameTreeNodeId, resolved.refAttr);
    return;
  }
  const objectId = await resolveObject(cdp, resolved.backendNodeId);
  await callOn(cdp, objectId, FOCUS_AND_SELECT);
}

export async function hoverTarget(tab: Tab, target: Target): Promise<{ x: number; y: number }> {
  const cdp = CdpSession.for(tab.view.webContents);
  const resolved = await resolveTarget(tab, target);
  if (resolved.kind === 'frame') {
    await hoverFrameElement(tab, resolved.frameTreeNodeId, resolved.refAttr);
    await delay(120);
    return { x: 0, y: 0 };
  }
  if (!(tab.isShown?.() ?? true)) {
    const objectId = await resolveObject(cdp, resolved.backendNodeId);
    await callOn(
      cdp,
      objectId,
      `function () {
        this.scrollIntoView({ block: 'center' });
        for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
          this.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true, view: window }));
        }
        return true;
      }`,
    );
    await delay(120);
    return { x: 0, y: 0 };
  }
  const point = await elementPoint(cdp, resolved.backendNodeId, resolved.frameId);
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    button: 'none',
  });
  await delay(120);
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

export async function scrollPage(
  tab: Tab,
  direction: 'up' | 'down' | 'left' | 'right',
  amount: number,
  target?: Target,
): Promise<void> {
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();
  if (target && (target.ref || target.selector || target.text)) {
    const resolved = await resolveTarget(tab, target);
    if (resolved.kind === 'frame') {
      await scrollFrameElement(tab, resolved.frameTreeNodeId, resolved.refAttr);
      await delay(120);
      return;
    }
    await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: resolved.backendNodeId });
    await delay(120);
    return;
  }
  const metrics = await cdp.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
    'Page.getLayoutMetrics',
  );
  const x = Math.round(metrics.cssLayoutViewport.clientWidth / 2);
  const y = Math.round(metrics.cssLayoutViewport.clientHeight / 2);
  const deltaX = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
  const deltaY = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
  if (!(tab.isShown?.() ?? true)) {
    await cdp.send('Runtime.evaluate', {
      expression: `window.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: 'instant' })`,
    });
    await delay(250);
    return;
  }
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX,
    deltaY,
    modifiers: 0,
  });
  await delay(250);
}

const KEY_DEFS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Insert: { key: 'Insert', code: 'Insert', vk: 45 },
};

export function parseKeySpec(spec: string): {
  key: string;
  code: string;
  vk: number;
  modifiers: number;
  text?: string;
} {
  const parts = spec.split('+').map((part) => part.trim()).filter(Boolean);
  const keyName = parts.pop() ?? '';
  let modifiers = 0;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') modifiers |= 2;
    else if (lower === 'shift') modifiers |= 8;
    else if (lower === 'alt') modifiers |= 1;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4;
  }

  const named = KEY_DEFS[keyName] ?? KEY_DEFS[keyName.charAt(0).toUpperCase() + keyName.slice(1)];
  if (named) return { ...named, modifiers };

  if (/^f\d{1,2}$/i.test(keyName)) {
    const index = Number(keyName.slice(1));
    if (index >= 1 && index <= 12) {
      return { key: `F${index}`, code: `F${index}`, vk: 111 + index, modifiers };
    }
  }
  if (keyName.length === 1) {
    const upper = keyName.toUpperCase();
    if (/[A-Z]/.test(upper)) {
      return {
        key: modifiers & 8 ? upper : keyName.toLowerCase(),
        code: `Key${upper}`,
        vk: upper.charCodeAt(0),
        modifiers,
        text: modifiers & (1 | 2 | 4) ? undefined : keyName,
      };
    }
    if (/[0-9]/.test(keyName)) {
      return { key: keyName, code: `Digit${keyName}`, vk: keyName.charCodeAt(0), modifiers, text: keyName };
    }
    return { key: keyName, code: '', vk: keyName.charCodeAt(0), modifiers, text: keyName };
  }
  throw new ToolError(`Unsupported key "${spec}". Use e.g. Enter, Tab, Escape, ArrowDown, Ctrl+A.`, 'bad_key');
}

export async function pressKey(tab: Tab, spec: string): Promise<void> {
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();
  const key = parseKeySpec(spec);
  if (!(tab.isShown?.() ?? true)) {
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.activeElement || document.body;
        const options = { key: ${JSON.stringify(key.key)}, code: ${JSON.stringify(key.code)}, bubbles: true, cancelable: true };
        const allowed = el.dispatchEvent(new KeyboardEvent('keydown', options));
        if (allowed && ${JSON.stringify(key.key)} === 'Enter') {
          if (el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
          else if (el.tagName === 'BUTTON' || el.tagName === 'A') el.click();
        }
        el.dispatchEvent(new KeyboardEvent('keyup', options));
        return true;
      })()`,
    });
    await delay(80);
    return;
  }
  const base = {
    key: key.key,
    code: key.code,
    windowsVirtualKeyCode: key.vk,
    nativeVirtualKeyCode: key.vk,
    modifiers: key.modifiers,
  };
  const hasText = key.text !== undefined && key.modifiers === 0;
  await cdp.send('Input.dispatchKeyEvent', {
    type: hasText ? 'keyDown' : 'rawKeyDown',
    ...base,
    ...(hasText ? { text: key.text, unmodifiedText: key.text } : {}),
  });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await delay(80);
}

export async function selectOption(
  tab: Tab,
  target: Target,
  value?: string,
  label?: string,
): Promise<string> {
  const cdp = CdpSession.for(tab.view.webContents);
  const resolved = await resolveTarget(tab, target);
  if (resolved.kind === 'frame') {
    return selectFrameOption(tab, resolved.frameTreeNodeId, resolved.refAttr, value, label);
  }
  const objectId = await resolveObject(cdp, resolved.backendNodeId);
  const selected = await callOn(
    cdp,
    objectId,
    `function (value, label) {
      if (!this.options) throw new Error('Element is not a <select>');
      const options = Array.from(this.options);
      const match = options.find((option) => value != null && option.value === value) ||
        options.find((option) => label != null && option.text.trim() === label) ||
        options.find((option) => label != null && option.text.includes(label));
      if (!match) throw new Error('Option not found');
      this.value = match.value;
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return match.text.trim();
    }`,
    [value ?? null, label ?? null],
  );
  return String(selected ?? '');
}
