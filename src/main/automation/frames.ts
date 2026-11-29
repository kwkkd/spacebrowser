import type { WebFrameMain } from 'electron';
import type { Tab } from '../spaces';
import { ToolError } from './cdp';

export interface FrameSnapshotElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
}

export interface FrameSnapshotResult {
  title: string;
  url: string;
  text: string;
  elements: FrameSnapshotElement[];
}

const FRAME_SNAPSHOT = `function (startRef, maxElements) {
  const norm = (value) => (value || '').replace(/\\s+/g, ' ').trim();
  const roleOf = (el) => {
    const explicit = (el.getAttribute('role') || '').toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'summary') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'hidden') return null;
      return 'textbox';
    }
    if (tag === 'img') return 'img';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'iframe') return 'iframe';
    if (el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0') return 'button';
    return null;
  };
  const nameOf = (el) => norm(
    el.getAttribute('aria-label') ||
    el.getAttribute('placeholder') ||
    el.getAttribute('alt') ||
    el.getAttribute('title') ||
    (el.tagName.toLowerCase() === 'input' ? '' : el.innerText) ||
    el.value ||
    ''
  ).slice(0, 160);

  const roots = [];
  const collectRoots = (root) => {
    roots.push(root);
    for (const node of root.querySelectorAll('*')) {
      if (node.shadowRoot) collectRoots(node.shadowRoot);
    }
  };
  collectRoots(document);

  for (const root of roots) {
    for (const el of root.querySelectorAll('[data-sb-ref]')) el.removeAttribute('data-sb-ref');
  }

  const elements = [];
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (elements.length >= maxElements) break;
      const role = roleOf(el);
      if (!role) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (el.getClientRects().length === 0 && role !== 'heading') continue;
      const name = nameOf(el);
      if (!name && !['textbox', 'searchbox', 'combobox', 'checkbox', 'radio'].includes(role)) continue;
      const ref = 'e' + (startRef + elements.length);
      el.setAttribute('data-sb-ref', ref);
      const item = { ref, role, name };
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton') {
        item.value = String(el.value ?? '').slice(0, 120);
      }
      if (role === 'checkbox' || role === 'radio') item.checked = !!el.checked;
      if (el.disabled) item.disabled = true;
      elements.push(item);
    }
  }

  return {
    title: document.title,
    url: location.href,
    text: norm(document.body ? document.body.innerText : '').slice(0, 260),
    elements,
  };
}`;

function frameList(tab: Tab): WebFrameMain[] {
  const main = tab.view.webContents.mainFrame;
  return main.framesInSubtree.filter((frame) => frame !== main && !frame.detached);
}

export async function snapshotFrames(
  tab: Tab,
  startRef: number,
): Promise<{ lines: string[]; count: number }> {
  const lines: string[] = [];
  let next = startRef;
  const frames = frameList(tab);

  for (const frame of frames) {
    if (!frame.url || frame.url === 'about:blank') continue;
    let result: FrameSnapshotResult | null = null;
    try {
      result = (await frame.executeJavaScript(
        `(${FRAME_SNAPSHOT})(${next}, 120)`,
        false,
      )) as FrameSnapshotResult;
    } catch {
      continue;
    }
    if (!result || (!result.elements.length && !result.text)) continue;

    lines.push(`[iframe ${frame.frameTreeNodeId}] "${result.title || 'iframe'}" — ${result.url}`);
    if (result.text) lines.push(`  text: "${result.text}"`);
    for (const element of result.elements) {
      const extras: string[] = [];
      if (element.value) extras.push(`value="${element.value.replace(/"/g, '\\"')}"`);
      if (element.checked) extras.push('checked');
      if (element.disabled) extras.push('disabled');
      lines.push(
        `  [${element.ref}] ${element.role} "${element.name.replace(/"/g, '\\"')}"${
          extras.length ? ` ${extras.join(' ')}` : ''
        }`,
      );
      tab.refs.set(element.ref, {
        kind: 'frame',
        frameTreeNodeId: frame.frameTreeNodeId,
        refAttr: element.ref,
        role: element.role,
        name: element.name,
        generation: tab.generation,
      });
    }
    next += result.elements.length;
  }

  return { lines, count: next - startRef };
}

export async function framesContain(
  tab: Tab,
  text?: string,
  selector?: string,
): Promise<boolean> {
  if (!text && !selector) return false;
  for (const frame of frameList(tab)) {
    if (!frame.url || frame.url === 'about:blank') continue;
    try {
      const found = await frame.executeJavaScript(
        `(() => {
          const selector = ${JSON.stringify(selector ?? null)};
          const text = ${JSON.stringify(text ?? null)};
          if (selector && !document.querySelector(selector)) return false;
          if (text) {
            const body = document.body ? (document.body.innerText || '') : '';
            if (!body.includes(text)) return false;
          }
          return true;
        })()`,
        false,
      );
      if (found) return true;
    } catch {
      // frame may be navigating or detached
    }
  }
  return false;
}

function findFrame(tab: Tab, frameTreeNodeId: number): WebFrameMain {
  const frame = tab.view.webContents.mainFrame.framesInSubtree.find(
    (item) => item.frameTreeNodeId === frameTreeNodeId,
  );
  if (!frame || frame.detached) {
    throw new ToolError(
      'The iframe that contained this element is no longer available. Take a new snapshot.',
      'frame_gone',
    );
  }
  return frame;
}

function refSelector(refAttr: string): string {
  if (!/^e\d+$/.test(refAttr)) throw new ToolError('Invalid frame ref.', 'bad_ref');
  return `[data-sb-ref="${refAttr}"]`;
}

export async function clickFrameElement(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
  clickCount = 1,
): Promise<void> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  try {
    await frame.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('Element not found in iframe');
        el.scrollIntoView({ block: 'center', inline: 'center' });
        if (typeof el.focus === 'function') el.focus();
        el.click();
        ${clickCount > 1 ? 'el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }));' : ''}
        return true;
      })()`,
      true,
    );
  } catch (error) {
    throw new ToolError(
      `Could not click inside the iframe: ${error instanceof Error ? error.message : String(error)}`,
      'frame_action_failed',
    );
  }
}

export async function hoverFrameElement(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
): Promise<void> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  await frame.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Element not found in iframe');
      el.scrollIntoView({ block: 'center' });
      for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true, view: window }));
      }
      return true;
    })()`,
    true,
  );
}

export async function fillFrameElement(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
  value: string,
  submit = false,
): Promise<string> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  try {
    return String(
      await frame.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('Element not found in iframe');
          el.scrollIntoView({ block: 'center' });
          el.focus();
          if (el.isContentEditable) {
            el.innerText = ${JSON.stringify(value)};
          } else {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
            if (setter) setter.call(el, ${JSON.stringify(value)});
            else el.value = ${JSON.stringify(value)};
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          ${submit ? `el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
          if (el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit();` : ''}
          return el.isContentEditable ? el.innerText : (el.value ?? '');
        })()`,
        true,
      ),
    );
  } catch (error) {
    throw new ToolError(
      `Could not fill inside the iframe: ${error instanceof Error ? error.message : String(error)}`,
      'frame_action_failed',
    );
  }
}

export async function focusFrameElement(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
): Promise<void> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  await frame.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Element not found in iframe');
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (typeof el.select === 'function') el.select();
      return true;
    })()`,
    true,
  );
}

export async function selectFrameOption(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
  value?: string,
  label?: string,
): Promise<string> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  try {
    return String(
      await frame.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el || !el.options) throw new Error('Element is not a select in the iframe');
          const options = Array.from(el.options);
          const match = options.find((option) => ${JSON.stringify(value ?? null)} != null && option.value === ${JSON.stringify(
            value ?? null,
          )}) ||
            options.find((option) => ${JSON.stringify(label ?? null)} != null && option.text.trim() === ${JSON.stringify(
              label ?? null,
            )}) ||
            options.find((option) => ${JSON.stringify(label ?? null)} != null && option.text.includes(${JSON.stringify(
              label ?? null,
            )}));
          if (!match) throw new Error('Option not found');
          el.value = match.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return match.text.trim();
        })()`,
        true,
      ),
    );
  } catch (error) {
    throw new ToolError(
      `Could not select inside the iframe: ${error instanceof Error ? error.message : String(error)}`,
      'frame_action_failed',
    );
  }
}

export async function scrollFrameElement(
  tab: Tab,
  frameTreeNodeId: number,
  refAttr: string,
): Promise<void> {
  const frame = findFrame(tab, frameTreeNodeId);
  const selector = refSelector(refAttr);
  await frame.executeJavaScript(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Element not found in iframe');
      el.scrollIntoView({ block: 'center', inline: 'center' });
      return true;
    })()`,
    true,
  );
}
