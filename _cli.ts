import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { createMinifier, type TypeScriptCompilerApi } from "./mod.ts";

/** Parsed CLI arguments. */
export interface ParsedCliArgs {
  help: boolean;
  write: boolean;
  keepJsDocs: boolean;
  output?: string;
  files: string[];
}

/** Injectable I/O dependencies for {@link runCli}. */
export interface CliIo {
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  readStdin(): Promise<string>;
  writeStdout(text: string): Promise<void>;
  writeStderr(text: string): Promise<void>;
  readonly isStdinTty: boolean;
  loadTypeScript(): Promise<TypeScriptCompilerApi>;
}

/** Runs the `dts-minify` CLI and returns the exit code. */
export async function runCli(
  args: readonly string[],
  io: CliIo = createDefaultCliIo(),
): Promise<number> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(args);
  } catch (err) {
    await io.writeStderr(`Error: ${formatError(err)}\n`);
    return 1;
  }

  if (parsed.help) {
    try {
      await io.writeStdout(getHelpText());
    } catch (err) {
      if (!isEpipeError(err)) {
        await io.writeStderr(`Error writing stdout: ${formatError(err)}\n`);
        return 1;
      }
    }
    return 0;
  }

  if (parsed.write && parsed.output != null) {
    await io.writeStderr(
      "Error: Cannot use both --write (-w) and --output (-o).\n",
    );
    return 1;
  }

  if (parsed.write) {
    if (parsed.files.length === 0) {
      await io.writeStderr(
        "Error: Option --write (-w) requires at least one file path.\n",
      );
      return 1;
    }
    if (parsed.files.includes("-")) {
      await io.writeStderr(
        "Error: Cannot use --write (-w) with stdin ('-').\n",
      );
      return 1;
    }
  } else if (parsed.files.length > 1) {
    await io.writeStderr(
      "Error: Multiple input files require --write (-w) to modify files in place.\n",
    );
    return 1;
  } else if (parsed.files.length === 0 && io.isStdinTty) {
    await io.writeStderr(getHelpText());
    return 1;
  }

  let minifier;
  try {
    const tsApi = await io.loadTypeScript();
    minifier = createMinifier(tsApi);
  } catch (err) {
    await io.writeStderr(`Error: ${formatError(err)}\n`);
    return 1;
  }

  const minifyOptions = parsed.keepJsDocs ? { keepJsDocs: true } : undefined;

  if (parsed.write) {
    for (const filePath of parsed.files) {
      try {
        const inputText = await io.readFile(filePath);
        const minifiedText = minifier.minify(inputText, minifyOptions);
        if (minifiedText !== inputText) {
          await io.writeFile(filePath, minifiedText);
        }
      } catch (err) {
        await io.writeStderr(
          `Error processing '${filePath}': ${formatError(err)}\n`,
        );
        return 1;
      }
    }
    return 0;
  }

  let inputText: string;
  const inputFile = parsed.files[0];
  const inputLabel = inputFile == null || inputFile === "-"
    ? "stdin"
    : `'${inputFile}'`;
  try {
    inputText = inputFile == null || inputFile === "-"
      ? await io.readStdin()
      : await io.readFile(inputFile);
  } catch (err) {
    await io.writeStderr(`Error reading ${inputLabel}: ${formatError(err)}\n`);
    return 1;
  }

  let minifiedText: string;
  try {
    minifiedText = minifier.minify(inputText, minifyOptions);
  } catch (err) {
    await io.writeStderr(
      `Error minifying ${inputLabel}: ${formatError(err)}\n`,
    );
    return 1;
  }

  try {
    if (parsed.output != null) {
      await io.writeFile(parsed.output, minifiedText);
    } else {
      await io.writeStdout(minifiedText);
    }
  } catch (err) {
    if (parsed.output == null && isEpipeError(err)) {
      return 0;
    }
    const label = parsed.output != null ? `'${parsed.output}'` : "stdout";
    await io.writeStderr(`Error writing ${label}: ${formatError(err)}\n`);
    return 1;
  }

  return 0;
}

/** Parses command-line arguments for the `dts-minify` CLI. */
export function parseCliArgs(args: readonly string[]): ParsedCliArgs {
  let help = false;
  let write = false;
  let keepJsDocs = false;
  let output: string | undefined;
  const files: string[] = [];
  let positionalOnly = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (positionalOnly) {
      files.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (arg === "-w" || arg === "--write") {
      write = true;
      continue;
    }
    if (arg === "--keep-jsdocs") {
      keepJsDocs = true;
      continue;
    }
    if (arg === "-o" || arg === "--output") {
      if (i + 1 >= args.length || args[i + 1].length === 0) {
        throw new Error(`Option '${arg}' requires a file path.`);
      }
      output = args[++i];
      continue;
    }
    if (arg.startsWith("--output=")) {
      const value = arg.slice("--output=".length);
      if (value.length === 0) {
        throw new Error("Option '--output' requires a file path.");
      }
      output = value;
      continue;
    }
    if (arg.startsWith("-o=")) {
      const value = arg.slice("-o=".length);
      if (value.length === 0) {
        throw new Error("Option '-o' requires a file path.");
      }
      output = value;
      continue;
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    files.push(arg);
  }

  return { help, write, keepJsDocs, output, files };
}

/** Returns the CLI usage and options text. */
export function getHelpText(): string {
  return [
    "Usage: dts-minify [options] [files...]",
    "",
    "Minifies TypeScript declaration files (.d.ts).",
    "Reads from stdin and writes to stdout when no files are provided (or when '-' is given).",
    "",
    "Options:",
    "  -w, --write          Overwrite input file(s) in place",
    "  -o, --output <file>  Write minified output to a file",
    "      --keep-jsdocs    Keep JSDoc comments in the output",
    "  -h, --help           Show this help message",
    "",
  ].join("\n");
}

function createDefaultCliIo(): CliIo {
  return {
    readFile: (path) => readFile(path, "utf8"),
    writeFile: (path, content) => writeFile(path, content, "utf8"),
    readStdin,
    writeStdout: (text) => writeStream(process.stdout, text, true),
    writeStderr: (text) => writeStream(process.stderr, text, false),
    // access process.stdin lazily so non-stdin invocations never open fd 0
    get isStdinTty() {
      return Boolean(process.stdin.isTTY);
    },
    loadTypeScript,
  };
}

async function loadTypeScript(): Promise<TypeScriptCompilerApi> {
  let mod: unknown;
  try {
    mod = await import("typescript");
  } catch (err) {
    if (!isModuleNotFoundError(err)) {
      throw err;
    }
    // fall back to resolving typescript from the caller's working directory (ex. npx or global installs)
    try {
      const cwdRequire = createRequire(
        pathToFileURL(join(process.cwd(), "package.json")),
      );
      mod = cwdRequire("typescript");
    } catch (cwdErr) {
      if (isModuleNotFoundError(cwdErr)) {
        throw new Error(
          "Could not load 'typescript'. Install it (e.g. 'npm install -D typescript') to use the dts-minify CLI.",
        );
      }
      throw cwdErr;
    }
  }

  return extractTypeScriptApi(mod);
}

function extractTypeScriptApi(mod: unknown): TypeScriptCompilerApi {
  const candidate = mod as
    & Partial<TypeScriptCompilerApi>
    & { default?: Partial<TypeScriptCompilerApi> };
  const tsApi = typeof candidate?.default?.createScanner === "function"
    ? candidate.default
    : candidate;
  if (
    tsApi == null ||
    typeof tsApi.createScanner !== "function" ||
    tsApi.ScriptTarget == null ||
    tsApi.LanguageVariant == null ||
    tsApi.SyntaxKind == null
  ) {
    throw new Error(
      "Loaded 'typescript' module does not export the expected TypeScript compiler API.",
    );
  }
  return tsApi as TypeScriptCompilerApi;
}

async function readStdin(): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  let result = "";
  for await (const chunk of process.stdin) {
    if (typeof chunk === "string") {
      result += chunk;
    } else {
      result += decoder.decode(chunk as Uint8Array, { stream: true });
    }
  }
  result += decoder.decode();
  return result;
}

function writeStream(
  stream: typeof process.stdout | typeof process.stderr,
  text: string,
  ignoreEpipe: boolean,
): Promise<void> {
  if (text.length === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onError = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      if (ignoreEpipe && isEpipeError(err)) {
        // keep suppressing follow-up EPIPE events on the broken pipe until process exit
        stream.on("error", suppressEpipe);
        resolve();
      } else {
        reject(err);
      }
    };
    stream.once("error", onError);
    stream.write(text, "utf8", (err) => {
      if (err != null) {
        onError(err);
        return;
      }
      if (!settled) {
        settled = true;
        stream.off("error", onError);
        resolve();
      }
    });
  });
}

function suppressEpipe(err: Error) {
  if (!isEpipeError(err)) {
    throw err;
  }
}

function isModuleNotFoundError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

function isEpipeError(err: unknown): boolean {
  return (err as { code?: string })?.code === "EPIPE";
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
