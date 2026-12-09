import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";

export interface CliRequest {
  /** File holding the character's system prompt. */
  systemPromptFile: string;
  /** The user turn, sent on stdin. */
  prompt: string;
  /** Continue this CLI session; omit to start a new one. */
  resumeSessionId?: string;
  /** Use this model for this call instead of the configured one. */
  model?: string;
  /** One-off call: don't save the session (used for the quick follow-up check). */
  noPersist?: boolean;
}

export interface CliResult {
  text: string;
  sessionId: string;
  /** Tokens in the conversation after this turn (input incl. cache, plus output). */
  contextTokens: number;
}

/** Thrown with details for the log; the channel only ever sees a generic message. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CliError";
  }
}

export interface Runner {
  run(req: CliRequest): Promise<CliResult>;
}

export interface ClaudeCliOptions {
  /** Command to run: "claude" by default, or a full path. */
  command?: string;
  model?: string;
  effort?: string;
  /** Working folder for the CLI: kept empty so the character has nothing to read. */
  sandboxDir: string;
  timeoutMs?: number;
}

/** Quote an argument for cmd.exe when we must spawn through a shell on Windows. */
function winQuote(arg: string): string {
  if (arg === "") return '""';
  if (/^[\w\-.:\\/=@]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""')}"`;
}

/**
 * Builds the `claude -p` argument list. Every customization that could act on
 * the PC is switched off: no built-in tools, no MCP servers, no skills, hooks,
 * plugins or CLAUDE.md (safe mode), no slash commands. Discord users' text only
 * ever reaches the model as the prompt on stdin.
 */
export function cliArgs(opts: ClaudeCliOptions, req: CliRequest): string[] {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--safe-mode",
    "--tools",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--system-prompt-file",
    req.systemPromptFile,
  ];
  const model = req.model ?? opts.model;
  if (model) args.push("--model", model);
  if (opts.effort && !req.model) args.push("--effort", opts.effort);
  if (req.resumeSessionId) args.push("--resume", req.resumeSessionId);
  if (req.noPersist) args.push("--no-session-persistence");
  return args;
}

/** Parse the JSON that `claude -p --output-format json` prints. */
export function parseCliOutput(stdout: string): CliResult {
  const start = stdout.indexOf("{");
  if (start < 0) throw new CliError("CLI printed no JSON", { stdout: stdout.slice(0, 2000) });
  let json: any;
  try {
    json = JSON.parse(stdout.slice(start));
  } catch {
    throw new CliError("CLI printed invalid JSON", { stdout: stdout.slice(0, 2000) });
  }
  if (json.is_error || json.subtype !== "success") {
    throw new CliError("CLI reported an error", {
      subtype: json.subtype,
      result: String(json.result ?? "").slice(0, 2000),
      terminal_reason: json.terminal_reason,
      api_error_status: json.api_error_status,
      session_id: json.session_id,
    });
  }
  const u = json.usage ?? {};
  const contextTokens =
    (u.input_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0) +
    (u.cache_read_input_tokens ?? 0) +
    (u.output_tokens ?? 0);
  const text = String(json.result ?? "").trim();
  if (!text) throw new CliError("CLI returned an empty reply", { session_id: json.session_id });
  return { text, sessionId: String(json.session_id ?? ""), contextTokens };
}

export class ClaudeCli implements Runner {
  constructor(private opts: ClaudeCliOptions) {}

  async run(req: CliRequest): Promise<CliResult> {
    await fs.mkdir(this.opts.sandboxDir, { recursive: true });
    const command = this.opts.command ?? "claude";
    const args = cliArgs(this.opts, req);
    const isWin = process.platform === "win32";
    const child = isWin
      ? spawn([command, ...args].map(winQuote).join(" "), { cwd: this.opts.sandboxDir, shell: true, windowsHide: true })
      : spawn(command, args, { cwd: this.opts.sandboxDir });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));

    const timeoutMs = this.opts.timeoutMs ?? 180_000;
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new CliError(`CLI timed out after ${timeoutMs / 1000}s`, { stderr: stderr.slice(-2000) }));
      }, timeoutMs);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new CliError(`Could not start "${command}": ${err.message}`));
      });
      child.on("close", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
      child.stdin.end(req.prompt);
    });

    if (code !== 0 && !stdout.includes("{")) {
      throw new CliError(`CLI exited with code ${code}`, { stderr: stderr.slice(-2000) });
    }
    try {
      return parseCliOutput(stdout);
    } catch (err) {
      if (err instanceof CliError) Object.assign(err.details, { exitCode: code, stderr: stderr.slice(-2000) });
      throw err;
    }
  }
}

export function sandboxPath(dataDir: string) {
  return path.join(dataDir, "cli-sandbox");
}
