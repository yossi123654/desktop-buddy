// The things the character can actually do on the computer.
// Each tool describes itself to the model, asks the user first, then runs.
//
// This file does not import Electron: anything that needs it (opening things,
// taking a screenshot) is passed in as a ToolHost, which keeps the tools easy
// to test and easy to extend.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { PermissionRequest } from './permissions';

type ToolResultContent = Anthropic.ToolResultBlockParam['content'];

export interface ToolHost {
  openExternal(url: string): Promise<void>;
  /** Resolves to an empty string on success, or an error message. */
  openPath(target: string): Promise<string>;
  captureScreen(): Promise<{ jpegBase64: string; width: number; height: number }>;
}

export interface ToolContext {
  ask(req: PermissionRequest): Promise<boolean>;
  signal: AbortSignal;
}

export interface ToolOutcome {
  content: ToolResultContent;
  isError?: boolean;
  /** Short note shown next to the step in the chat bubble. */
  note?: string;
}

export interface LocalTool {
  def: Anthropic.Tool;
  /** One-line description of this call, shown in the chat bubble. */
  label(input: Record<string, unknown>): string;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>;
}

const IS_WINDOWS = process.platform === 'win32';
const MAX_OUTPUT_CHARS = 12_000;
const MAX_FILE_BYTES = 100_000;
const MAX_DIR_ENTRIES = 300;
const MAX_COMMAND_CHARS = 8_000;

const DENIED: ToolOutcome = {
  content:
    'The user did not allow this action. Do not retry it or work around it; tell them briefly and ask what they would like instead.',
  isError: true,
  note: 'not allowed',
};

// ---------- helpers ----------

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function shorten(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function clip(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor(max * 0.6));
  const tail = text.slice(-Math.floor(max * 0.35));
  return `${head}\n… [${text.length - head.length - tail.length} characters left out] …\n${tail}`;
}

/** Expands ~ and %VARIABLES%, and resolves relative paths from the home folder. */
export function expandPath(input: string): string {
  let p = input.trim().replace(/^["']|["']$/g, '');
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    p = path.join(os.homedir(), p.slice(1));
  }
  p = p.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name: string) => process.env[name] ?? whole);
  return path.resolve(os.homedir(), p);
}

/** Files that normally hold passwords, keys or tokens. read_file leaves them alone. */
export function looksSecret(target: string): boolean {
  const p = target.replace(/\\/g, '/').toLowerCase();
  const name = p.split('/').pop() ?? '';
  if (/(^|\/)\.(ssh|aws|gnupg|azure|kube)(\/|$)/.test(p)) return true;
  if (/^\.env(\..*)?$/.test(name) && name !== '.env.example') return true;
  if (/^(id_rsa|id_ed25519|id_ecdsa|\.npmrc|\.netrc|\.git-credentials|credentials|login data|cookies)$/.test(name)) return true;
  return /\.(pem|key|pfx|p12|kdbx)$/.test(name);
}

/** PowerShell reports errors to a pipe as XML. Turn that back into plain text. */
function cleanCliXml(text: string): string {
  if (!text.includes('#< CLIXML')) return text;
  const parts: string[] = [];
  const re = /<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) parts.push(m[1]);
  const decoded = parts
    .join('')
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_w, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  const outside = text.replace(/#< CLIXML[\s\S]*?<\/Objs>/g, '').trim();
  return [outside, decoded.trim()].filter(Boolean).join('\n');
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (IS_WINDOWS) {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // Already gone.
  }
}

/** Runs a PowerShell command on Windows (or sh elsewhere) and collects its output. */
export function runShell(command: string, timeoutMs: number, signal: AbortSignal): Promise<CommandResult> {
  return new Promise((resolve) => {
    let child;
    try {
      if (IS_WINDOWS) {
        // -EncodedCommand avoids every quoting problem; UTF-8 output keeps Hebrew readable.
        const script =
          "$ProgressPreference='SilentlyContinue';" +
          '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false;' +
          command;
        const encoded = Buffer.from(script, 'utf16le').toString('base64');
        child = spawn(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', encoded],
          { cwd: os.homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        );
      } else {
        child = spawn('/bin/sh', ['-c', command], {
          cwd: os.homedir(),
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        });
      }
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: String(err), timedOut: false, aborted: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let done = false;
    const cap = MAX_OUTPUT_CHARS * 4;

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < cap) stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < cap) stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      killTree(child.pid);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });

    const stripBom = (text: string): string => text.replace(/^\uFEFF/, '');
    const finish = (code: number | null, extraErr = ''): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve({ code, stdout: stripBom(stdout), stderr: cleanCliXml(stripBom(stderr) + extraErr), timedOut, aborted });
    };
    child.on('error', (err) => finish(null, String(err)));
    child.on('close', (code) => finish(code));
    // A program the command started (say, Notepad) can keep the output pipes open
    // long after the command itself has ended. Do not wait for it.
    child.on('exit', (code) => {
      setTimeout(() => {
        finish(code);
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 400);
    });
  });
}

function formatCommandResult(r: CommandResult): string {
  const lines: string[] = [];
  if (r.aborted) lines.push('Stopped by the user before it finished.');
  else if (r.timedOut) lines.push('Timed out and was stopped.');
  else lines.push(`Exit code: ${r.code ?? 'unknown'}`);
  lines.push('--- output ---', r.stdout.trim() ? clip(r.stdout.trim()) : '(none)');
  if (r.stderr.trim()) lines.push('--- errors ---', clip(r.stderr.trim(), 4000));
  return lines.join('\n');
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ---------- the tools ----------

export function createTools(host: ToolHost): LocalTool[] {
  const shellName = IS_WINDOWS ? 'PowerShell' : 'shell (sh)';

  const runCommand: LocalTool = {
    def: {
      name: 'run_command',
      description:
        `Run a ${shellName} command on the user's computer and get back its output and exit code. ` +
        'Use it for system information, finding and organising files, checking processes, network checks, ' +
        'running scripts and command-line programs, and anything else a terminal can do. ' +
        "It starts in the user's home folder, is not interactive (never wait for typed input), and is stopped after the timeout. " +
        'The user sees the exact command and must approve it before it runs, so keep each command focused and readable. ' +
        'Prefer reversible actions: for example, move files to the Recycle Bin instead of deleting them permanently.',
      input_schema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: `The ${shellName} command to run.` },
          reason: {
            type: 'string',
            description: 'One short sentence, in the language the user is using, saying why you are running this.',
          },
          timeout_seconds: {
            type: 'integer',
            description: 'How long to let it run. Default 60, maximum 300.',
          },
        },
        required: ['command', 'reason'],
      },
    },
    label: (input) => `Running: ${shorten(str(input.command), 90)}`,
    async run(input, ctx) {
      const command = str(input.command).trim();
      if (!command) return { content: 'No command was given.', isError: true };
      if (command.length > MAX_COMMAND_CHARS) {
        return {
          content: `That command is too long (${command.length} characters, the limit is ${MAX_COMMAND_CHARS}). Split it into smaller steps.`,
          isError: true,
        };
      }
      const allowed = await ctx.ask({
        tool: 'run_command',
        title: 'Run this command?',
        detail: `${str(input.reason).trim() || 'No reason given.'}\n\n${command}`,
        canAlways: false,
      });
      if (!allowed) return DENIED;

      const seconds = Math.max(5, Math.min(300, Number(input.timeout_seconds) || 60));
      const result = await runShell(command, seconds * 1000, ctx.signal);
      const failed = result.aborted || result.timedOut || result.code !== 0;
      return {
        content: formatCommandResult(result),
        isError: failed,
        note: result.aborted ? 'stopped' : result.timedOut ? 'timed out' : failed ? `exit ${result.code}` : undefined,
      };
    },
  };

  const open: LocalTool = {
    def: {
      name: 'open',
      description:
        'Open something for the user to see or use: a web address (https://…), a file or folder (opens in its default app), ' +
        "an application by name (for example 'notepad', 'calc', 'code', 'chrome'), or a Windows settings link (for example 'ms-settings:display'). " +
        'Use this, not run_command, whenever the goal is simply to open something.',
      input_schema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'The URL, path, application name or settings link to open.' },
          arguments: {
            type: 'string',
            description: 'Optional arguments when the target is an application, for example a file path to open in it.',
          },
        },
        required: ['target'],
      },
    },
    label: (input) => `Opening ${shorten(str(input.target), 80)}`,
    async run(input, ctx) {
      const target = str(input.target).trim();
      const args = str(input.arguments).trim();
      if (!target) return { content: 'No target was given.', isError: true };

      const isWeb = /^https?:\/\//i.test(target);
      const allowed = await ctx.ask({
        tool: 'open',
        title: isWeb ? 'Open this web page?' : 'Open this?',
        detail: args ? `${target}\nwith: ${args}` : target,
        // Opening can start any program or send data to any address, so it is asked every time.
        canAlways: false,
      });
      if (!allowed) return DENIED;

      if (isWeb) {
        try {
          const url = new URL(target);
          await host.openExternal(url.toString());
          return { content: `Opened ${url.toString()} in the default browser.` };
        } catch (err) {
          return { content: `Could not open that address: ${String(err)}`, isError: true };
        }
      }

      const asPath = expandPath(target);
      const looksLikePath = /[\\/]/.test(target) || target.startsWith('~') || /^[A-Za-z]:/.test(target);
      if (!args && looksLikePath && fs.existsSync(asPath)) {
        const error = await host.openPath(asPath);
        return error ? { content: `Could not open ${asPath}: ${error}`, isError: true } : { content: `Opened ${asPath}.` };
      }

      // An application name, a protocol link, or an application with arguments.
      const command = IS_WINDOWS
        ? `Start-Process -FilePath ${psQuote(looksLikePath && fs.existsSync(asPath) ? asPath : target)}` +
          (args ? ` -ArgumentList ${psQuote(args)}` : '')
        : `(xdg-open ${JSON.stringify(target)} || open ${JSON.stringify(target)}) >/dev/null 2>&1`;
      const result = await runShell(command, 20_000, ctx.signal);
      if (result.code === 0) return { content: `Started ${target}${args ? ` with ${args}` : ''}.` };
      return {
        content: `Could not open "${target}".\n${clip(result.stderr.trim() || result.stdout.trim() || 'No details.', 1500)}`,
        isError: true,
        note: 'failed',
      };
    },
  };

  const readFile: LocalTool = {
    def: {
      name: 'read_file',
      description:
        'Read a text file, or list the contents of a folder, on the user\'s computer. ' +
        `Text files are returned up to ${MAX_FILE_BYTES / 1000} KB; folders list names, sizes and modified dates. ` +
        "Paths may start with ~ for the home folder (for example '~/Desktop/notes.txt') or use %USERPROFILE% style variables.",
      input_schema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path, or a path starting with ~.' },
        },
        required: ['path'],
      },
    },
    label: (input) => `Reading ${shorten(str(input.path), 80)}`,
    async run(input, ctx) {
      const target = expandPath(str(input.path));
      if (looksSecret(target)) {
        return {
          content: `${target} looks like a file that holds passwords or keys, so it is not read. Tell the user they can open it themselves.`,
          isError: true,
          note: 'skipped: secrets',
        };
      }
      const allowed = await ctx.ask({
        tool: 'read_file',
        title: 'Read this?',
        detail: target,
        canAlways: true,
      });
      if (!allowed) return DENIED;

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(target);
      } catch {
        return { content: `Nothing exists at ${target}.`, isError: true, note: 'not found' };
      }

      if (stat.isDirectory()) {
        const entries = await fs.promises.readdir(target, { withFileTypes: true });
        const rows: string[] = [];
        for (const entry of entries.slice(0, MAX_DIR_ENTRIES)) {
          if (entry.isDirectory()) {
            rows.push(`[folder] ${entry.name}`);
            continue;
          }
          try {
            const s = await fs.promises.stat(path.join(target, entry.name));
            rows.push(`${entry.name}  (${formatBytes(s.size)}, modified ${s.mtime.toISOString().slice(0, 10)})`);
          } catch {
            rows.push(entry.name);
          }
        }
        const more = entries.length > MAX_DIR_ENTRIES ? `\n… and ${entries.length - MAX_DIR_ENTRIES} more` : '';
        return {
          content: `Folder ${target} (${entries.length} items):\n${rows.join('\n') || '(empty)'}${more}`,
          note: `${entries.length} items`,
        };
      }

      const handle = await fs.promises.open(target, 'r');
      try {
        const length = Math.min(stat.size, MAX_FILE_BYTES);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, 0);
        if (buffer.subarray(0, 8000).includes(0)) {
          return {
            content: `${target} is not a text file (${formatBytes(stat.size)}), so its contents cannot be shown. Use the open tool to show it to the user instead.`,
            isError: true,
            note: 'not text',
          };
        }
        const text = buffer.toString('utf8');
        const cut = stat.size > MAX_FILE_BYTES ? `\n… [file is ${formatBytes(stat.size)}; only the first ${formatBytes(MAX_FILE_BYTES)} is shown]` : '';
        return { content: `Contents of ${target}:\n${text}${cut}`, note: formatBytes(stat.size) };
      } finally {
        await handle.close();
      }
    },
  };

  const writeFile: LocalTool = {
    def: {
      name: 'write_file',
      description:
        'Create a text file (or replace one) with the given contents. Missing folders are created. ' +
        'By default it refuses to replace an existing file; set overwrite to true only when the user wants the old contents replaced.',
      input_schema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path, or a path starting with ~.' },
          content: { type: 'string', description: 'The full text to put in the file.' },
          overwrite: { type: 'boolean', description: 'Replace the file if it already exists. Default false.' },
        },
        required: ['path', 'content'],
      },
    },
    label: (input) => `Writing ${shorten(str(input.path), 80)}`,
    async run(input, ctx) {
      const target = expandPath(str(input.path));
      const content = str(input.content);
      const overwrite = input.overwrite === true;
      const exists = fs.existsSync(target);
      if (exists && !overwrite) {
        return {
          content: `${target} already exists. Nothing was written. Ask the user whether to replace it, then call again with overwrite set to true, or choose another name.`,
          isError: true,
          note: 'already exists',
        };
      }
      const preview = content.length > 600 ? `${content.slice(0, 600)}\n… (${content.length} characters in total)` : content;
      const allowed = await ctx.ask({
        tool: 'write_file',
        title: exists ? 'Replace this file?' : 'Create this file?',
        detail: `${target}\n\n${preview}`,
        canAlways: false,
      });
      if (!allowed) return DENIED;
      try {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, content, 'utf8');
      } catch (err) {
        return { content: `Could not write ${target}: ${String(err)}`, isError: true, note: 'failed' };
      }
      return {
        content: `${exists ? 'Replaced' : 'Created'} ${target} (${formatBytes(Buffer.byteLength(content, 'utf8'))}).`,
      };
    },
  };

  const lookAtScreen: LocalTool = {
    def: {
      name: 'look_at_screen',
      description:
        "Take a screenshot of the user's screen so you can see what they see. " +
        'Use it when they ask about something on screen ("what is this error?", "what does this button do?") or when you need to check the result of something you opened. ' +
        'Your own chat bubble is hidden while the picture is taken.',
      input_schema: { type: 'object', properties: {} },
    },
    label: () => 'Looking at the screen',
    async run(_input, ctx) {
      const allowed = await ctx.ask({
        tool: 'look_at_screen',
        title: 'Take a screenshot?',
        detail: 'A picture of your screen is sent to the AI model so it can see what you see.',
        canAlways: true,
      });
      if (!allowed) return DENIED;
      try {
        const shot = await host.captureScreen();
        return {
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: shot.jpegBase64 } },
            { type: 'text', text: `Screenshot of the user's screen (${shot.width}×${shot.height}).` },
          ],
        };
      } catch (err) {
        return { content: `Could not take a screenshot: ${String(err)}`, isError: true, note: 'failed' };
      }
    },
  };

  return [runCommand, open, readFile, writeFile, lookAtScreen];
}
