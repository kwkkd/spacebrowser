import type { Tab } from '../spaces';
import { CdpSession, ToolError } from './cdp';
import { snapshotFrames } from './frames';

interface AXValue {
  type?: string;
  value?: unknown;
}

interface AXProperty {
  name: string;
  value?: AXValue;
}

interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  description?: AXValue;
  value?: AXValue;
  properties?: AXProperty[];
  backendDOMNodeId?: number;
  childIds?: string[];
  parentId?: string;
  frameId?: string;
}

export type SnapshotMode = 'interactive' | 'text' | 'full';

export interface SnapshotOptions {
  mode?: SnapshotMode;
  maxChars?: number;
}

const REF_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'treeitem',
  'listbox',
  'disclosuretriangle',
  'popupbutton',
  'menubutton',
  'togglebutton',
]);

const STRUCTURAL_ROLES = new Set([
  'heading',
  'img',
  'image',
  'dialog',
  'alertdialog',
  'alert',
  'status',
  'progressbar',
  'figure',
  'caption',
  'list',
  'table',
]);

const SKIP_ROLES = new Set([
  'none',
  'generic',
  'presentation',
  'inlinetextbox',
  'linebreak',
  'paragraph',
  'section',
  'group',
  'listitem',
  'row',
  'cell',
  'columnheader',
  'rowheader',
  'main',
  'navigation',
  'contentinfo',
  'banner',
  'complementary',
  'form',
  'region',
  'article',
  'document',
  'application',
  'rootwebarea',
  'webarea',
  'statictext',
]);

const ACTIONABLE_TEXT_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'option',
  'menuitem',
]);

function clean(value: unknown, limit = 160): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
}

function prop(node: AXNode, name: string): unknown {
  return node.properties?.find((item) => item.name === name)?.value?.value;
}

function escapeQuotes(text: string): string {
  return text.replace(/"/g, '\\"');
}

export async function takeSnapshot(tab: Tab, options: SnapshotOptions = {}): Promise<string> {
  const mode = options.mode ?? 'interactive';
  const maxChars = Math.min(Math.max(options.maxChars ?? 30000, 1000), 120000);
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();

  if (mode === 'text') {
    return readPageText(tab, maxChars);
  }

  const { nodes } = await cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree');
  if (!nodes || nodes.length === 0) {
    throw new ToolError('The page returned an empty accessibility tree.', 'empty_snapshot');
  }

  const byId = new Map<string, AXNode>();
  for (const node of nodes) byId.set(node.nodeId, node);
  const roots = nodes.filter((node) => !node.parentId);
  const mainFrameId = await getMainFrameId(cdp);

  tab.refs.clear();
  tab.generation += 1;
  let refCounter = 0;

  const lines: string[] = [];
  let textBudget = mode === 'full' ? Number.POSITIVE_INFINITY : 8000;
  let totalChars = 0;
  let elementCount = 0;
  let truncated = false;

  const emit = (line: string): boolean => {
    if (totalChars + line.length + 1 > maxChars) {
      truncated = true;
      return false;
    }
    lines.push(line);
    totalChars += line.length + 1;
    elementCount += 1;
    return true;
  };

  const walk = (node: AXNode, depth: number, parentName: string): boolean => {
    if (node.ignored && node.role?.value !== 'rootwebarea') {
      for (const childId of node.childIds ?? []) {
        const child = byId.get(childId);
        if (child && !walk(child, depth, parentName)) return false;
      }
      return true;
    }

    const role = clean(node.role?.value, 40).toLowerCase();
    const name = clean(node.name?.value);
    const value = clean(node.value?.value, 200);
    const description = clean(node.description?.value, 120);
    let nextDepth = depth;
    let emitted = false;

    if (role === 'statictext') {
      const text = clean(node.name?.value ?? node.value?.value, 400);
      if (text && text !== parentName && textBudget > 0) {
        const budgeted = text.length > 240 ? `${text.slice(0, 240)}…` : text;
        const prefix = '  '.repeat(Math.min(depth, 8));
        if (emit(`${prefix}${escapeQuotes(budgeted)}`)) {
          textBudget -= budgeted.length;
          emitted = true;
        }
      }
    } else if (role === 'rootwebarea' || role === 'webarea') {
      // container only
    } else if (STRUCTURAL_ROLES.has(role)) {
      const label = name || description;
      if (label || role === 'dialog' || role === 'alertdialog') {
        const prefix = '  '.repeat(Math.min(depth, 8));
        if (role === 'heading') {
          const level = prop(node, 'level');
          const suffix = level ? ` level=${level}` : '';
          emitted = emit(`${prefix}heading "${escapeQuotes(label)}"${suffix}`);
        } else if (role === 'img' || role === 'image') {
          if (label) emitted = emit(`${prefix}img "${escapeQuotes(label)}"`);
        } else {
          emitted = emit(`${prefix}${role} "${escapeQuotes(label)}"`);
        }
      }
    } else if (REF_ROLES.has(role)) {
      const label = name || description || value;
      const extras: string[] = [];
      if ((role === 'textbox' || role === 'searchbox' || role === 'combobox') && value) {
        extras.push(`value="${escapeQuotes(value)}"`);
      }
      const checked = prop(node, 'checked');
      if (checked === true) extras.push('checked');
      if (checked === 'mixed') extras.push('checked=mixed');
      if (prop(node, 'disabled') === true) extras.push('disabled');
      if (prop(node, 'expanded') === true) extras.push('expanded');
      if (prop(node, 'selected') === true) extras.push('selected');
      if (prop(node, 'required') === true) extras.push('required');
      if (prop(node, 'invalid') === true || prop(node, 'invalid') === 'true') extras.push('invalid');

      let ref: string | undefined;
      if (node.backendDOMNodeId !== undefined) {
        refCounter += 1;
        ref = `e${refCounter}`;
        tab.refs.set(ref, {
          kind: 'cdp',
          backendNodeId: node.backendDOMNodeId,
          frameId: node.frameId,
          role,
          name: label,
          generation: tab.generation,
        });
      }
      const prefix = '  '.repeat(Math.min(depth, 8));
      const refText = ref ? `[${ref}] ` : '';
      const suffix = extras.length ? ` ${extras.join(' ')}` : '';
      emitted = emit(`${prefix}${refText}${role} "${escapeQuotes(label)}"${suffix}`);
      if (emitted) nextDepth = depth + 1;
      // Avoid duplicating the control's own label as a child text node.
      parentName = label;
    } else if (SKIP_ROLES.has(role)) {
      if (role === 'listitem' || role === 'row') nextDepth = depth;
    } else if (mode === 'full' && role) {
      const label = name || value;
      if (label) {
        const prefix = '  '.repeat(Math.min(depth, 8));
        emitted = emit(`${prefix}${role} "${escapeQuotes(label)}"`);
      }
    }

    if (!emitted) nextDepth = depth;
    const childDepth = emitted ? nextDepth : depth;
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId);
      if (!child) continue;
      if (!walk(child, childDepth, parentName)) return false;
    }
    return true;
  };

  for (const root of roots) {
    if (!walk(root, 0, '')) break;
  }

  const frameSnapshot = await snapshotFrames(tab, refCounter + 1);
  if (frameSnapshot.lines.length > 0) {
    if (lines.length > 0 && !truncated) emit('');
    for (const line of frameSnapshot.lines) {
      if (!emit(line)) break;
    }
    refCounter += frameSnapshot.count;
  }

  const title = clean(tab.title, 120);
  const header = [
    `Page: ${title || '(untitled)'}`,
    `URL: ${tab.url}`,
    `Mode: ${mode} · elements: ${elementCount}${truncated ? ' (truncated)' : ''}`,
    '',
  ];
  const body = lines.join('\n');
  let output = `${header.join('\n')}${body}`;
  if (truncated) {
    output += `\n\n… Snapshot truncated at ${maxChars} characters. Narrow the page, use mode="text", or raise max_chars.`;
  }
  return output;
}

async function getMainFrameId(cdp: CdpSession): Promise<string> {
  try {
    const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    return frameTree.frame.id;
  } catch {
    return '';
  }
}

export async function readPageText(tab: Tab, maxChars = 30000): Promise<string> {
  const cdp = CdpSession.for(tab.view.webContents);
  await cdp.ensure();
  const expression = `(() => {
    const main = document.querySelector('main, article, [role=main]') || document.body;
    if (!main) return '';
    const text = (main.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim();
    return text;
  })()`;
  const result = await cdp.send<{
    result: { value?: string };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', { expression, returnByValue: true });
  if (result.exceptionDetails) {
    throw new ToolError(
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Failed to read page',
      'read_failed',
    );
  }
  const text = result.result?.value ?? '';
  const header = `Page: ${tab.title}\nURL: ${tab.url}\n\n`;
  const budget = Math.max(1000, maxChars - header.length);
  if (text.length > budget) {
    return `${header}${text.slice(0, budget)}\n\n… Truncated at ${budget} characters.`;
  }
  return `${header}${text || '(No visible text)'}`;
}
