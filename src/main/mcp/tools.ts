import { app, nativeImage } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { McpInfo } from '../../shared/types';
import type { Space, SpaceManager, Tab } from '../spaces';
import type { Store } from '../store';
import type { Automation } from '../automation/engine';
import { ToolError, delay } from '../automation/cdp';
import { focusTarget, resolveTarget, typeIntoFocused } from '../automation/actions';
import type { Target } from '../automation/actions';
import { CdpSession } from '../automation/cdp';

export interface ToolContext {
  spaces: SpaceManager;
  automation: Automation;
  store: Store;
  mcpInfo: () => McpInfo;
}

export interface ToolResult {
  text: string;
  image?: { data: string; mimeType: string };
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
}

type Args = Record<string, unknown>;

const SPACE_PROP = {
  type: 'string',
  description: 'Space id or name (e.g. "s2" or "Agent"). Omit to use the default agent Space.',
};

const TAB_PROP = {
  type: ['string', 'number'],
  description: 'Tab id (e.g. "t3"), 1-based index, or "active". Omit for the Space\'s active tab.',
};

const TARGET_PROPS = {
  ref: {
    type: 'string',
    description: 'Element ref from the latest snapshot (e.g. "e12"). Preferred over selector/text.',
  },
  selector: { type: 'string', description: 'CSS selector fallback when no snapshot ref is available.' },
  text: { type: 'string', description: 'Visible link/button text fallback when no ref is available.' },
};

const MODES = ['interactive', 'text', 'full'];

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function asBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function mb(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createTools(ctx: ToolContext): ToolDefinition[] {
  const activity = new Map<string, number>();
  const activityTimers = new Map<string, NodeJS.Timeout>();

  function touch(space: Space, label: string): void {
    const stamp = Date.now();
    activity.set(space.id, stamp);
    ctx.spaces.markBusy(space, label);
    const previous = activityTimers.get(space.id);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      activityTimers.delete(space.id);
      if (activity.get(space.id) === stamp) {
        activity.delete(space.id);
        ctx.spaces.clearBusy(space);
      }
    }, 1500);
    activityTimers.set(space.id, timer);
  }

  function getSpace(args: Args, create = true): Space {
    const space = ctx.spaces.resolveSpace(asString(args.space), create);
    if (!space) {
      throw new ToolError(
        'Space not found. Call space_list to see the available Spaces, or space_create to make one.',
        'space_not_found',
      );
    }
    return space;
  }

  function getTab(args: Args, create = true): { space: Space; tab: Tab } {
    const space = getSpace(args, create);
    const tab = ctx.spaces.resolveTab(space, args.tab as string | number | undefined, create);
    if (!tab) {
      throw new ToolError(
        `No tab in Space "${space.name}". Call tab_new first.`,
        'tab_not_found',
      );
    }
    return { space, tab };
  }

  function targetOf(args: Args): Target {
    const ref = asString(args.ref);
    const selector = asString(args.selector);
    const text = asString(args.text);
    if (!ref && !selector && !text) {
      throw new ToolError('Provide ref (from a snapshot), selector, or text.', 'missing_target');
    }
    return { ref, selector, text };
  }

  function tabLine(tab: Tab): string {
    return `${tab.id} "${tab.title || '(untitled)'}" ${tab.url}`;
  }

  function spaceLine(space: Space, activeId: string | null): string {
    const flags = [space.kind, space.id === activeId ? 'shown' : '', space.busy ? 'busy' : '']
      .filter(Boolean)
      .join(' · ');
    return `- ${space.name} (${space.id}) [${flags}] — ${space.tabs.length} tab(s)`;
  }

  function defaultAgent(): Space | undefined {
    return ctx.spaces.resolveSpace(undefined, false);
  }

  const tools: ToolDefinition[] = [
    {
      name: 'browser_status',
      description:
        'Show the browser version, MCP endpoint, every Space, and each Space\'s tabs. Call this first when you need to understand the current browser state.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const info = ctx.mcpInfo();
        const spaces = [...ctx.spaces.spaces.values()];
        const agent = defaultAgent();
        const lines = [
          `${app.getName()} ${app.getVersion()} · Chromium ${process.versions.chrome} · ${process.platform}`,
          `MCP: ${info.running ? 'running' : 'stopped'} at ${info.endpoint} (${info.calls} calls)`,
          `Default agent Space: ${agent ? `${agent.name} (${agent.id})` : 'not created yet'}`,
          '',
          'Spaces:',
          ...spaces.map((space) => spaceLine(space, ctx.spaces.activeSpaceId)),
          ...spaces.flatMap((space) => space.tabs.map((tab) => `  ${tabLine(tab)}`)),
        ];
        return { text: lines.join('\n') };
      },
    },
    {
      name: 'space_list',
      description:
        'List Spaces and their tabs. Spaces isolate agent work from the user\'s Personal Space. Use the returned ids or names in the "space" argument of other tools.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const spaces = [...ctx.spaces.spaces.values()];
        const lines = spaces.map((space) => {
          const header = spaceLine(space, ctx.spaces.activeSpaceId);
          const tabs = space.tabs.map((tab) => `    ${tabLine(tab)}`).join('\n');
          return tabs ? `${header}\n${tabs}` : header;
        });
        return { text: lines.join('\n') };
      },
    },
    {
      name: 'space_create',
      description:
        'Create a new isolated agent Space with its own tabs. The user keeps browsing in their Personal Space while you work here. Returns the new Space id.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional Space name, e.g. "Competitor research".' },
        },
      },
      handler: async (args) => {
        const name = asString(args.name);
        const space = ctx.spaces.createSpace(name, 'agent');
        return {
          text: `Created Space "${space.name}" (${space.id}) with tab ${space.activeTabId}. Pass space: "${space.id}" to work in it.`,
        };
      },
    },
    {
      name: 'space_close',
      description: 'Close an agent Space and all of its tabs. The Personal Space cannot be closed.',
      inputSchema: {
        type: 'object',
        properties: { space: SPACE_PROP },
        required: ['space'],
      },
      handler: async (args) => {
        const space = getSpace(args, false);
        if (space.kind === 'personal') {
          throw new ToolError('The Personal Space cannot be closed.', 'personal_space');
        }
        ctx.spaces.closeSpace(space.id);
        return { text: `Closed Space "${space.name}" (${space.id}).` };
      },
    },
    {
      name: 'space_switch',
      description:
        'Bring a Space to the front so the user can watch it. This changes what the user sees; use it only when asked or when handing work over.',
      inputSchema: {
        type: 'object',
        properties: { space: SPACE_PROP },
        required: ['space'],
      },
      handler: async (args) => {
        const space = getSpace(args, false);
        ctx.spaces.activateSpace(space.id);
        return { text: `Showing Space "${space.name}" (${space.id}).` };
      },
    },
    {
      name: 'tab_list',
      description: 'List the tabs in a Space, with their ids, titles, and URLs.',
      inputSchema: {
        type: 'object',
        properties: { space: SPACE_PROP },
      },
      handler: async (args) => {
        const space = getSpace(args, false);
        if (space.tabs.length === 0) return { text: `Space "${space.name}" has no tabs.` };
        const lines = space.tabs.map(
          (tab) => `${tab.id === space.activeTabId ? '*' : ' '} ${tabLine(tab)}`,
        );
        return { text: `Space "${space.name}" (${space.id}):\n${lines.join('\n')}` };
      },
    },
    {
      name: 'tab_new',
      description: 'Open a new tab in a Space and optionally navigate to a URL.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL or search query. Omit for a blank new tab.' },
          space: SPACE_PROP,
          activate: {
            type: 'boolean',
            description: 'Make this the Space\'s active tab (default true). Does not switch the user\'s view.',
          },
        },
      },
      handler: async (args) => {
        const space = getSpace(args);
        touch(space, 'tab_new');
        const tab = ctx.spaces.createTab(space.id, asString(args.url) ?? 'spacebrowser://newtab/', {
          activate: asBool(args.activate) ?? true,
        });
        if (asString(args.url)) await ctx.automation.waitForLoad(tab, 20000);
        return {
          text: `Opened tab ${tab.id} in Space "${space.name}" (${space.id}).\n${tabLine(tab)}`,
        };
      },
    },
    {
      name: 'tab_close',
      description: 'Close a tab in a Space.',
      inputSchema: {
        type: 'object',
        properties: { tab: TAB_PROP, space: SPACE_PROP },
        required: ['tab'],
      },
      handler: async (args) => {
        const { space, tab } = getTab(args, false);
        const label = tabLine(tab);
        ctx.spaces.closeTab(space.id, tab.id);
        return { text: `Closed ${label}` };
      },
    },
    {
      name: 'tab_select',
      description:
        'Make a tab the active tab of its Space, so later tool calls without "tab" use it. Does not switch the user\'s visible Space.',
      inputSchema: {
        type: 'object',
        properties: { tab: TAB_PROP, space: SPACE_PROP },
        required: ['tab'],
      },
      handler: async (args) => {
        const { space, tab } = getTab(args, false);
        ctx.spaces.setActiveTab(space.id, tab.id, false);
        return { text: `Active tab in Space "${space.name}" is now ${tab.id}.\n${tabLine(tab)}` };
      },
    },
    {
      name: 'tab_move',
      description:
        'Move a tab to another Space, for example to hand a page the agent opened over to the user\'s Personal Space.',
      inputSchema: {
        type: 'object',
        properties: {
          tab: TAB_PROP,
          space: SPACE_PROP,
          to_space: { type: 'string', description: 'Destination Space id or name (e.g. "personal").' },
        },
        required: ['tab', 'to_space'],
      },
      handler: async (args) => {
        const { tab } = getTab(args, false);
        const toSpace = ctx.spaces.resolveSpace(asString(args.to_space), true);
        if (!toSpace) throw new ToolError('Destination Space not found.', 'space_not_found');
        ctx.spaces.moveTab(tab.id, toSpace.id);
        return { text: `Moved tab ${tab.id} to Space "${toSpace.name}" (${toSpace.id}).` };
      },
    },
    {
      name: 'navigate',
      description:
        'Navigate a tab to a URL. Accepts full URLs, bare domains (https:// is added), or a search query. Waits for the page to load, then returns the final URL and title.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL or search query.' },
          space: SPACE_PROP,
          tab: TAB_PROP,
          wait_until: {
            type: 'string',
            enum: ['load', 'domcontentloaded', 'networkidle'],
            description: 'When to return (default "load").',
          },
        },
        required: ['url'],
      },
      handler: async (args) => {
        const url = asString(args.url);
        if (!url) throw new ToolError('url is required.', 'missing_url');
        const { space, tab } = getTab(args);
        touch(space, 'navigate');
        const wait = (asString(args.wait_until) ?? 'load') as 'load' | 'domcontentloaded' | 'networkidle';
        await ctx.automation.navigate(tab, url, wait);
        return {
          text: `Navigated to "${tab.title}"\nURL: ${tab.url}\nSpace: ${space.name} (${space.id}) · Tab: ${tab.id}${
            tab.error ? `\nPage error: ${tab.error}` : ''
          }`,
        };
      },
    },
    {
      name: 'go_back',
      description: 'Go back in a tab\'s history and wait for the page to load.',
      inputSchema: { type: 'object', properties: { space: SPACE_PROP, tab: TAB_PROP } },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'go_back');
        const nav = tab.view.webContents.navigationHistory;
        const before = tab.url;
        if (nav?.canGoBack()) {
          ctx.spaces.goBack(tab);
        } else {
          await tab.view.webContents.executeJavaScript('history.back()');
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (tab.url === before) {
          throw new ToolError('No previous page in history.', 'no_history');
        }
        await ctx.automation.waitForLoad(tab, 15000);
        return { text: `Went back to "${tab.title}"\nURL: ${tab.url}` };
      },
    },
    {
      name: 'go_forward',
      description: 'Go forward in a tab\'s history and wait for the page to load.',
      inputSchema: { type: 'object', properties: { space: SPACE_PROP, tab: TAB_PROP } },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'go_forward');
        const nav = tab.view.webContents.navigationHistory;
        const before = tab.url;
        if (nav?.canGoForward()) {
          ctx.spaces.goForward(tab);
        } else {
          await tab.view.webContents.executeJavaScript('history.forward()');
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (tab.url === before) {
          throw new ToolError('No next page in history.', 'no_history');
        }
        await ctx.automation.waitForLoad(tab, 15000);
        return { text: `Went forward to "${tab.title}"\nURL: ${tab.url}` };
      },
    },
    {
      name: 'reload',
      description: 'Reload the current page.',
      inputSchema: { type: 'object', properties: { space: SPACE_PROP, tab: TAB_PROP } },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'reload');
        ctx.spaces.reload(tab);
        await ctx.automation.waitForLoad(tab, 20000);
        return { text: `Reloaded "${tab.title}"\nURL: ${tab.url}` };
      },
    },
    {
      name: 'snapshot',
      description:
        'Return a compact accessibility-tree snapshot of the page with stable element refs such as [e12]. Call this before clicking or filling. mode="interactive" (default) lists controls, headings and short text; mode="text" returns readable page text; mode="full" lists every accessibility node. Refs expire after navigation or another snapshot.',
      inputSchema: {
        type: 'object',
        properties: {
          space: SPACE_PROP,
          tab: TAB_PROP,
          mode: { type: 'string', enum: MODES, description: 'Snapshot mode (default "interactive").' },
          max_chars: { type: 'number', description: 'Maximum characters to return (default 30000).' },
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'snapshot');
        const mode = (asString(args.mode) ?? 'interactive') as 'interactive' | 'text' | 'full';
        const text = await ctx.automation.snapshot(tab, {
          mode,
          maxChars: asNumber(args.max_chars),
        });
        return { text };
      },
    },
    {
      name: 'click',
      description:
        'Click an element by snapshot ref, CSS selector, or visible text. Waits briefly for navigation after the click. Prefer refs from the latest snapshot.',
      inputSchema: {
        type: 'object',
        properties: {
          ...TARGET_PROPS,
          space: SPACE_PROP,
          tab: TAB_PROP,
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button.' },
          click_count: { type: 'number', description: '1 for a click, 2 for a double-click.' },
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'click');
        const before = tab.url;
        const result = await ctx.automation.click(tab, targetOf(args), {
          button: (asString(args.button) as 'left' | 'right' | 'middle') ?? 'left',
          clickCount: asNumber(args.click_count) ?? 1,
        });
        const changed = tab.url !== before ? `\nPage changed to "${tab.title}" — ${tab.url}` : '';
        return {
          text: `Clicked ${result.label ? `"${result.label}"` : 'the element'} at (${result.x}, ${result.y}).${changed}`,
        };
      },
    },
    {
      name: 'fill',
      description:
        'Clear a text field and fill it with a value. Optionally press Enter afterwards to submit. Use a snapshot ref or a selector.',
      inputSchema: {
        type: 'object',
        properties: {
          ...TARGET_PROPS,
          value: { type: 'string', description: 'Text to fill in. May be empty to clear the field.' },
          submit: { type: 'boolean', description: 'Press Enter after filling (default false).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['value'],
      },
      handler: async (args) => {
        if (args.value === undefined) throw new ToolError('value is required.', 'missing_value');
        const { space, tab } = getTab(args);
        touch(space, 'fill');
        const result = await ctx.automation.fill(
          tab,
          targetOf(args),
          String(args.value ?? ''),
          asBool(args.submit) ?? false,
        );
        return { text: `Filled "${result.label}" — the field now contains "${result.value}".` };
      },
    },
    {
      name: 'type_text',
      description:
        'Type text into the focused element, or focus an element first and type into it. Useful for contenteditable editors and search-as-you-type inputs.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to type.' },
          ref: TARGET_PROPS.ref,
          selector: TARGET_PROPS.selector,
          submit: { type: 'boolean', description: 'Press Enter after typing (default false).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['text'],
      },
      handler: async (args) => {
        const text = asString(args.text);
        if (text === undefined) throw new ToolError('text is required.', 'missing_text');
        const { space, tab } = getTab(args);
        touch(space, 'type_text');
        if (args.ref || args.selector) {
          await focusTarget(tab, { ref: asString(args.ref), selector: asString(args.selector) });
        }
        await typeIntoFocused(tab, text);
        if (asBool(args.submit)) await ctx.automation.pressKey(tab, 'Enter');
        return { text: `Typed ${text.length} character(s) into the focused element.` };
      },
    },
    {
      name: 'press_key',
      description:
        'Press a keyboard key in the page. Examples: Enter, Tab, Escape, Backspace, ArrowDown, PageDown, Ctrl+A, Ctrl+Enter, Shift+Tab.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Key or key combination, e.g. "Enter" or "Ctrl+A".' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['key'],
      },
      handler: async (args) => {
        const key = asString(args.key);
        if (!key) throw new ToolError('key is required.', 'missing_key');
        const { space, tab } = getTab(args);
        touch(space, 'press_key');
        await ctx.automation.pressKey(tab, key);
        return { text: `Pressed ${key}.` };
      },
    },
    {
      name: 'scroll',
      description:
        'Scroll the page by a pixel amount, or scroll a specific element into view. direction defaults to "down", amount to 800px.',
      inputSchema: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction.' },
          amount: { type: 'number', description: 'Pixels to scroll (default 800).' },
          ...TARGET_PROPS,
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'scroll');
        const direction = (asString(args.direction) ?? 'down') as 'up' | 'down' | 'left' | 'right';
        const amount = asNumber(args.amount) ?? 800;
        const target =
          args.ref || args.selector || args.text ? targetOf(args) : undefined;
        await ctx.automation.scroll(tab, direction, amount, target);
        return {
          text: target
            ? `Scrolled the target element into view.`
            : `Scrolled ${direction} by ${amount}px.`,
        };
      },
    },
    {
      name: 'select_option',
      description: 'Choose an option in a native <select> element by value or visible label.',
      inputSchema: {
        type: 'object',
        properties: {
          ...TARGET_PROPS,
          value: { type: 'string', description: 'Option value attribute.' },
          label: { type: 'string', description: 'Visible option text (used when value is omitted).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const value = asString(args.value);
        const label = asString(args.label);
        if (!value && !label) throw new ToolError('Provide value or label.', 'missing_option');
        const { space, tab } = getTab(args);
        touch(space, 'select_option');
        const selected = await ctx.automation.selectOption(tab, targetOf(args), value, label);
        return { text: `Selected "${selected}".` };
      },
    },
    {
      name: 'hover',
      description: 'Move the mouse over an element, for menus and tooltips.',
      inputSchema: {
        type: 'object',
        properties: { ...TARGET_PROPS, space: SPACE_PROP, tab: TAB_PROP },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'hover');
        const point = await ctx.automation.hover(tab, targetOf(args));
        return { text: `Hovering at (${point.x}, ${point.y}).` };
      },
    },
    {
      name: 'wait_for',
      description:
        'Wait until a selector appears, text appears on the page, the URL contains a string, or a fixed time passes. Returns when the condition is met or fails on timeout.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector to wait for.' },
          text: { type: 'string', description: 'Text that must appear in the page body.' },
          url_contains: { type: 'string', description: 'Substring the URL must contain.' },
          time_ms: { type: 'number', description: 'Fixed wait in milliseconds (only if no other condition).' },
          timeout_ms: { type: 'number', description: 'Maximum wait (default 15000).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'wait_for');
        const message = await ctx.automation.waitFor(
          tab,
          {
            selector: asString(args.selector),
            text: asString(args.text),
            urlContains: asString(args.url_contains),
            timeMs: asNumber(args.time_ms),
          },
          asNumber(args.timeout_ms) ?? 15000,
        );
        return { text: message };
      },
    },
    {
      name: 'screenshot',
      description:
        'Capture a PNG screenshot of the tab and return it as an image. Use full_page=true for the whole scrollable page. Prefer snapshot for reading text; use screenshots for visual layout checks.',
      inputSchema: {
        type: 'object',
        properties: {
          full_page: { type: 'boolean', description: 'Capture the full scrollable page (default false).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'screenshot');
        let buffer = await ctx.automation.screenshot(tab, asBool(args.full_page) ?? false);
        if (buffer.length > 2 * 1024 * 1024) {
          try {
            buffer = nativeImage.createFromBuffer(buffer).resize({ width: 1200 }).toPNG();
          } catch {
            // keep original
          }
        }
        return {
          text: `Screenshot of "${tab.title}"\nURL: ${tab.url}\n${mb(buffer.length)} PNG`,
          image: { data: buffer.toString('base64'), mimeType: 'image/png' },
        };
      },
    },
    {
      name: 'eval',
      description:
        'Run a JavaScript expression in the page and return its JSON result. Use for quick DOM checks and computed values; prefer snapshot + click/fill for normal interaction.',
      inputSchema: {
        type: 'object',
        properties: {
          expression: {
            type: 'string',
            description: 'JavaScript expression or statements, e.g. "document.title" or "location.href".',
          },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['expression'],
      },
      handler: async (args) => {
        const expression = asString(args.expression);
        if (!expression) throw new ToolError('expression is required.', 'missing_expression');
        if (!ctx.store.settings.get().allowEval) {
          throw new ToolError('Page evaluation is disabled in Settings.', 'eval_disabled');
        }
        const { space, tab } = getTab(args);
        touch(space, 'eval');
        const result = await ctx.automation.evaluate(tab, expression);
        return { text: `Result:\n${result}` };
      },
    },
    {
      name: 'console_logs',
      description: 'Read recent browser console messages for a tab, useful for debugging web apps.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Number of recent messages (default 50, max 200).' },
          level: { type: 'string', description: 'Optional level filter: log, warning, error, info.' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args, false);
        const text = ctx.automation.consoleLogs(
          tab,
          asNumber(args.limit) ?? 50,
          asString(args.level),
        );
        return { text: `Console for ${tab.id} (${tab.title}):\n${text}` };
      },
    },
    {
      name: 'read_page',
      description:
        'Return the visible text of the page\'s main content as clean Markdown-free text. Cheaper than a full snapshot for reading articles and documentation.',
      inputSchema: {
        type: 'object',
        properties: {
          max_chars: { type: 'number', description: 'Maximum characters (default 30000).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'read_page');
        const text = await ctx.automation.readText(tab, asNumber(args.max_chars) ?? 30000);
        return { text };
      },
    },
    {
      name: 'downloads_list',
      description: 'List files downloaded in this browser session with their state and size.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const items = [...ctx.spaces.downloads.values()].sort((a, b) => b.startedAt - a.startedAt);
        if (items.length === 0) return { text: 'No downloads yet.' };
        return {
          text: items
            .map(
              (item) =>
                `- ${item.filename} — ${item.state} · ${mb(item.receivedBytes)}${
                  item.totalBytes ? ` / ${mb(item.totalBytes)}` : ''
                }\n  ${item.path}`,
            )
            .join('\n'),
        };
      },
    },
    {
      name: 'download_wait',
      description: 'Wait until all in-progress downloads finish, then list them.',
      inputSchema: {
        type: 'object',
        properties: {
          timeout_ms: { type: 'number', description: 'Maximum wait (default 60000).' },
        },
      },
      handler: async (args) => {
        const timeout = asNumber(args.timeout_ms) ?? 60000;
        const started = Date.now();
        while (Date.now() - started < timeout) {
          const active = [...ctx.spaces.downloads.values()].some((item) => item.state === 'progressing');
          if (!active) break;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        const items = [...ctx.spaces.downloads.values()].sort((a, b) => b.startedAt - a.startedAt);
        if (items.length === 0) return { text: 'No downloads started within the timeout.' };
        const active = items.some((item) => item.state === 'progressing');
        return {
          text: `${active ? 'Still downloading (timeout reached):' : 'Downloads finished:'}\n${items
            .map((item) => `- ${item.filename} — ${item.state} · ${mb(item.receivedBytes)} · ${item.path}`)
            .join('\n')}`,
        };
      },
    },
    {
      name: 'tab_duplicate',
      description: 'Duplicate a tab in the same Space and return the new tab id.',
      inputSchema: {
        type: 'object',
        properties: { space: SPACE_PROP, tab: TAB_PROP },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args, false);
        touch(space, 'tab_duplicate');
        const created = ctx.spaces.createTab(space.id, tab.url, { activate: true });
        return { text: `Duplicated ${tab.id} as ${created.id} in ${space.name} (${space.id}).\nURL: ${created.url}` };
      },
    },
    {
      name: 'find',
      description:
        'Find text in the current tab using the browser find engine. Returns match counts; use find_next=true to jump to the next match.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to find in the page.' },
          forward: { type: 'boolean', description: 'Search forward (default true).' },
          find_next: { type: 'boolean', description: 'Jump to the next match instead of starting a new search.' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['text'],
      },
      handler: async (args) => {
        const text = asString(args.text);
        if (!text) throw new ToolError('text is required.', 'missing_text');
        const { space, tab } = getTab(args, false);
        touch(space, 'find');
        const wc = tab.view.webContents;
        const result = await new Promise<{ matches: number; activeMatchOrdinal: number }>((resolve, reject) => {
          const timer = setTimeout(() => {
            wc.removeListener('found-in-page', onFound);
            reject(new ToolError(`No find result for "${text}" within 5000 ms.`, 'find_timeout'));
          }, 5000);
          const onFound = (
            _event: Electron.Event,
            details: { matches: number; activeMatchOrdinal: number },
          ) => {
            clearTimeout(timer);
            wc.removeListener('found-in-page', onFound);
            resolve(details);
          };
          wc.once('found-in-page', onFound);
          wc.findInPage(text, {
            forward: asBool(args.forward) ?? true,
            findNext: asBool(args.find_next) ?? false,
          });
        });
        if (result.matches === 0) return { text: `No matches for "${text}".` };
        return {
          text: `${result.activeMatchOrdinal}/${result.matches} matches for "${text}" in ${tab.id}.`,
        };
      },
    },
    {
      name: 'zoom',
      description: 'Change page zoom for a tab. Actions: in, out, reset, or set with percent (25-500).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['in', 'out', 'reset', 'set'], description: 'Zoom action (default reset).' },
          percent: { type: 'number', description: 'Target zoom percentage when action=set.' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args, false);
        touch(space, 'zoom');
        const action = (asString(args.action) ?? 'reset') as 'in' | 'out' | 'reset' | 'set';
        let factor: number;
        if (action === 'set') {
          const percent = asNumber(args.percent);
          if (!percent) throw new ToolError('percent is required when action=set.', 'missing_percent');
          factor = Math.min(5, Math.max(0.25, percent / 100));
          tab.view.webContents.setZoomFactor(factor);
          ctx.spaces.broadcast();
        } else {
          factor = ctx.spaces.zoomTab(tab, action);
        }
        return { text: `Zoom for ${tab.id}: ${Math.round(factor * 100)}%.` };
      },
    },
    {
      name: 'upload_file',
      description:
        'Set files on a file input without opening a dialog. Pass absolute paths in files. The input is chosen by ref, selector, or text.',
      inputSchema: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Absolute paths of files to attach.',
          },
          ...TARGET_PROPS,
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
        required: ['files'],
      },
      handler: async (args) => {
        const files = Array.isArray(args.files)
          ? args.files.filter((item): item is string => typeof item === 'string' && item.length > 0)
          : [];
        if (files.length === 0) throw new ToolError('files must contain at least one absolute path.', 'missing_files');
        const missing = files.filter((file) => !existsSync(file));
        if (missing.length > 0) {
          throw new ToolError(`File not found: ${missing.join(', ')}`, 'file_not_found');
        }
        const { space, tab } = getTab(args);
        touch(space, 'upload_file');
        const resolved = await resolveTarget(tab, targetOf(args));
        if (resolved.kind === 'frame') {
          throw new ToolError('upload_file does not support elements inside iframes yet.', 'frame_unsupported');
        }
        const cdp = CdpSession.for(tab.view.webContents);
        await cdp.ensure();
        await cdp.send('DOM.setFileInputFiles', {
          files,
          backendNodeId: resolved.backendNodeId,
        });
        await delay(250);
        return { text: `Attached ${files.length} file(s) to "${resolved.label}":\n${files.join('\n')}` };
      },
    },
    {
      name: 'save_screenshot',
      description:
        'Capture a PNG screenshot and save it to disk. Returns the absolute file path. Use full_page=true for the whole page.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute output path. Defaults to Downloads/SpaceBrowser Screenshots.' },
          full_page: { type: 'boolean', description: 'Capture the whole scrollable page (default false).' },
          space: SPACE_PROP,
          tab: TAB_PROP,
        },
      },
      handler: async (args) => {
        const { space, tab } = getTab(args);
        touch(space, 'save_screenshot');
        const buffer = await ctx.automation.screenshot(tab, asBool(args.full_page) ?? false);
        const requested = asString(args.path);
        const target = requested
          ? requested
          : join(
              app.getPath('downloads'),
              'SpaceBrowser Screenshots',
              `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
            );
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, buffer);
        return { text: `Saved ${Math.round(buffer.length / 1024)} KB screenshot to ${target}` };
      },
    },
  ];

  return tools;
}
