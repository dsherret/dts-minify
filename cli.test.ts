import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ts } from "ts-morph";
import { type CliIo, getHelpText, parseCliArgs, runCli } from "./_cli.ts";

Deno.test("parseCliArgs parses flags, values, and positional arguments", () => {
  assertEquals(parseCliArgs([]), {
    help: false,
    write: false,
    keepJsDocs: false,
    output: undefined,
    files: [],
  });
  assertEquals(parseCliArgs(["-w", "a.d.ts", "b.d.ts"]), {
    help: false,
    write: true,
    keepJsDocs: false,
    output: undefined,
    files: ["a.d.ts", "b.d.ts"],
  });
  assertEquals(parseCliArgs(["--write", "a.d.ts"]), {
    help: false,
    write: true,
    keepJsDocs: false,
    output: undefined,
    files: ["a.d.ts"],
  });
  assertEquals(
    parseCliArgs(["--keep-jsdocs", "-o", "out.d.ts", "in.d.ts"]),
    {
      help: false,
      write: false,
      keepJsDocs: true,
      output: "out.d.ts",
      files: ["in.d.ts"],
    },
  );
  assertEquals(parseCliArgs(["--output", "out.d.ts", "in.d.ts"]), {
    help: false,
    write: false,
    keepJsDocs: false,
    output: "out.d.ts",
    files: ["in.d.ts"],
  });
  assertEquals(parseCliArgs(["--output=out.d.ts", "-"]), {
    help: false,
    write: false,
    keepJsDocs: false,
    output: "out.d.ts",
    files: ["-"],
  });
  assertEquals(parseCliArgs(["-o=out.d.ts", "--", "-weird.d.ts"]), {
    help: false,
    write: false,
    keepJsDocs: false,
    output: "out.d.ts",
    files: ["-weird.d.ts"],
  });
  assertEquals(parseCliArgs(["-w", "--help"]), {
    help: true,
    write: true,
    keepJsDocs: false,
    output: undefined,
    files: [],
  });
  assertEquals(parseCliArgs(["-h"]), {
    help: true,
    write: false,
    keepJsDocs: false,
    output: undefined,
    files: [],
  });

  assertThrows(() => parseCliArgs(["-o"]), Error, "requires a file path");
  assertThrows(() => parseCliArgs(["--output"]), Error, "requires a file path");
  assertThrows(() => parseCliArgs(["-o", ""]), Error, "requires a file path");
  assertThrows(
    () => parseCliArgs(["--output", ""]),
    Error,
    "requires a file path",
  );
  assertThrows(
    () => parseCliArgs(["--output="]),
    Error,
    "requires a file path",
  );
  assertThrows(() => parseCliArgs(["-o="]), Error, "requires a file path");
  assertThrows(() => parseCliArgs(["--unknown"]), Error, "Unknown option");
});

Deno.test("runCli prints help text for --help / -h", async () => {
  const mock1 = createMockIo({ isStdinTty: true });
  assertEquals(await runCli(["--help"], mock1.io), 0);
  assertEquals(mock1.stdout, getHelpText());
  assertEquals(mock1.stderr, "");

  const mock2 = createMockIo({ isStdinTty: true });
  assertEquals(await runCli(["-h"], mock2.io), 0);
  assertEquals(mock2.stdout, getHelpText());
  assertEquals(mock2.stderr, "");
});

Deno.test("runCli minifies a single file to stdout", async () => {
  const mock = createMockIo({
    files: {
      "a.d.ts": "/** doc */\nexport declare class Foo {\n  x: number;\n}\n",
    },
  });
  const code = await runCli(["a.d.ts"], mock.io);
  assertEquals(code, 0);
  assertEquals(mock.stdout, "export declare class Foo{x:number;}");
  assertEquals(mock.stderr, "");
});

Deno.test("runCli handles empty and comment-only input", async () => {
  const mock = createMockIo({
    stdin: "// just a comment\n/* another comment */\n",
    isStdinTty: false,
  });
  assertEquals(await runCli([], mock.io), 0);
  assertEquals(mock.stdout, "");
  assertEquals(mock.stderr, "");
});

Deno.test("runCli supports --keep-jsdocs", async () => {
  const mock = createMockIo({
    files: {
      "a.d.ts": "/** doc */\nexport type A = 1;\n",
    },
  });
  const code = await runCli(["--keep-jsdocs", "a.d.ts"], mock.io);
  assertEquals(code, 0);
  assertEquals(mock.stdout, "/** doc */export type A=1;");
});

Deno.test("runCli minifies from stdin when no file or '-' is given", async () => {
  const mock1 = createMockIo({
    stdin: "export type A = 1;\n",
    isStdinTty: false,
  });
  assertEquals(await runCli([], mock1.io), 0);
  assertEquals(mock1.stdout, "export type A=1;");

  const mock2 = createMockIo({
    stdin: "export type B = 2;\n",
    isStdinTty: true,
  });
  assertEquals(await runCli(["-"], mock2.io), 0);
  assertEquals(mock2.stdout, "export type B=2;");
});

Deno.test("runCli shows usage on stderr when invoked with no files on a TTY", async () => {
  const mock = createMockIo({ isStdinTty: true });
  assertEquals(await runCli([], mock.io), 1);
  assertEquals(mock.stdout, "");
  assertEquals(mock.stderr, getHelpText());
});

Deno.test("runCli supports -o / --output for files, same-path overwrite, and stdin", async () => {
  const mock = createMockIo({
    files: { "in.d.ts": "export type A = 1;\n" },
  });
  assertEquals(await runCli(["in.d.ts", "-o", "out.d.ts"], mock.io), 0);
  assertEquals(mock.stdout, "");
  assertEquals(mock.files.get("out.d.ts"), "export type A=1;");

  assertEquals(await runCli(["in.d.ts", "--output", "in.d.ts"], mock.io), 0);
  assertEquals(mock.files.get("in.d.ts"), "export type A=1;");

  const mockStdin = createMockIo({
    stdin: "export type B = 2;\n",
    isStdinTty: false,
  });
  assertEquals(await runCli(["--output=out2.d.ts"], mockStdin.io), 0);
  assertEquals(mockStdin.files.get("out2.d.ts"), "export type B=2;");
});

Deno.test("runCli supports -w / --write on multiple files and skips unchanged files", async () => {
  const mock = createMockIo({
    files: {
      "a.d.ts": "export type A = 1;\n",
      "b.d.ts": "export type B=2;",
    },
  });
  assertEquals(await runCli(["-w", "a.d.ts", "b.d.ts"], mock.io), 0);
  assertEquals(mock.files.get("a.d.ts"), "export type A=1;");
  assertEquals(mock.files.get("b.d.ts"), "export type B=2;");
  assertEquals(mock.writtenFiles, ["a.d.ts"]);
  assertEquals(mock.stdout, "");
  assertEquals(mock.stderr, "");
});

Deno.test("runCli rejects invalid flag combinations and surfaces errors cleanly", async () => {
  const mock1 = createMockIo();
  assertEquals(await runCli(["-w", "-o", "out.d.ts", "a.d.ts"], mock1.io), 1);
  assertStringIncludes(mock1.stderr, "Cannot use both --write");

  const mock2 = createMockIo();
  assertEquals(await runCli(["-w"], mock2.io), 1);
  assertStringIncludes(mock2.stderr, "requires at least one file path");

  const mock3 = createMockIo();
  assertEquals(await runCli(["-w", "-"], mock3.io), 1);
  assertStringIncludes(mock3.stderr, "Cannot use --write (-w) with stdin");

  const mock4 = createMockIo();
  assertEquals(await runCli(["a.d.ts", "b.d.ts"], mock4.io), 1);
  assertStringIncludes(mock4.stderr, "Multiple input files require --write");

  const mock5 = createMockIo();
  assertEquals(await runCli(["--nope"], mock5.io), 1);
  assertStringIncludes(mock5.stderr, "Unknown option: --nope");

  const mock6 = createMockIo();
  assertEquals(await runCli(["missing.d.ts"], mock6.io), 1);
  assertStringIncludes(mock6.stderr, "Error reading 'missing.d.ts'");

  const mock7 = createMockIo({
    loadTypeScript: () =>
      Promise.reject(new Error("Could not load 'typescript'.")),
  });
  assertEquals(await runCli(["-"], mock7.io), 1);
  assertStringIncludes(mock7.stderr, "Could not load 'typescript'.");

  const mockWriteFail = createMockIo({
    files: { "a.d.ts": "export type A = 1;\n" },
  });
  assertEquals(
    await runCli(["-w", "a.d.ts", "missing.d.ts"], mockWriteFail.io),
    1,
  );
  assertStringIncludes(mockWriteFail.stderr, "Error processing 'missing.d.ts'");

  const mockReadStdinFail = createMockIo();
  mockReadStdinFail.io.readStdin = () =>
    Promise.reject(new Error("stdin boom"));
  assertEquals(await runCli(["-"], mockReadStdinFail.io), 1);
  assertStringIncludes(
    mockReadStdinFail.stderr,
    "Error reading stdin: stdin boom",
  );

  const mockWriteOutFail = createMockIo({
    files: { "a.d.ts": "export type A = 1;\n" },
  });
  mockWriteOutFail.io.writeFile = () => Promise.reject(new Error("disk full"));
  assertEquals(
    await runCli(["a.d.ts", "-o", "out.d.ts"], mockWriteOutFail.io),
    1,
  );
  assertStringIncludes(
    mockWriteOutFail.stderr,
    "Error writing 'out.d.ts': disk full",
  );

  const mockStdoutFail = createMockIo({
    files: { "a.d.ts": "export type A = 1;\n" },
  });
  mockStdoutFail.io.writeStdout = () =>
    Promise.reject(new Error("stdout boom"));
  assertEquals(await runCli(["a.d.ts"], mockStdoutFail.io), 1);
  assertStringIncludes(
    mockStdoutFail.stderr,
    "Error writing stdout: stdout boom",
  );

  const mockHelpFail = createMockIo();
  mockHelpFail.io.writeStdout = () => Promise.reject(new Error("help boom"));
  assertEquals(await runCli(["--help"], mockHelpFail.io), 1);
  assertStringIncludes(mockHelpFail.stderr, "Error writing stdout: help boom");

  const mockEpipe = createMockIo({
    files: { "a.d.ts": "export type A = 1;\n" },
  });
  mockEpipe.io.writeStdout = () => {
    const err = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    return Promise.reject(err);
  };
  assertEquals(await runCli(["a.d.ts"], mockEpipe.io), 0);
  assertEquals(mockEpipe.stderr, "");
  assertEquals(await runCli(["--help"], mockEpipe.io), 0);
  assertEquals(mockEpipe.stderr, "");

  const mockMinifyThrow = createMockIo({
    stdin: "export type A = 1;",
    loadTypeScript: () =>
      Promise.resolve({
        ScriptTarget: ts.ScriptTarget,
        LanguageVariant: ts.LanguageVariant,
        SyntaxKind: ts.SyntaxKind,
        createScanner() {
          return {
            scan() {
              throw new Error("scanner exploded");
            },
            setText() {},
            hasPrecedingLineBreak: () => false,
            reScanTemplateToken: () => ts.SyntaxKind.TemplateTail,
            getTokenFullStart: () => 0,
            getTokenStart: () => 0,
            getTokenEnd: () => 0,
          };
        },
      }),
  });
  assertEquals(await runCli(["-"], mockMinifyThrow.io), 1);
  assertStringIncludes(
    mockMinifyThrow.stderr,
    "Error minifying stdin: scanner exploded",
  );
});

Deno.test("runCli works end-to-end on real files with -w and -o", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dts-minify-cli-"));
  try {
    const fileA = join(dir, "a.d.ts");
    const fileB = join(dir, "b.d.ts");
    const fileOut = join(dir, "out.d.ts");
    await writeFile(fileA, "/** doc */\nexport type A = 1;\n", "utf8");
    await writeFile(fileB, "export interface B {\n  x: string;\n}\n", "utf8");

    assertEquals(await runCli([fileA, "-o", fileOut]), 0);
    assertEquals(await readFile(fileOut, "utf8"), "export type A=1;");

    assertEquals(await runCli(["-w", "--keep-jsdocs", fileA, fileB]), 0);
    assertEquals(
      await readFile(fileA, "utf8"),
      "/** doc */export type A=1;",
    );
    assertEquals(
      await readFile(fileB, "utf8"),
      "export interface B{x:string;}",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

Deno.test("cli entrypoint handles large UTF-8 stdin, non-zero exit codes, and broken stdout pipes", async () => {
  const isDeno = import.meta.url.endsWith(".ts");
  const cliPath = fileURLToPath(
    new URL(isDeno ? "./cli.ts" : "./cli.js", import.meta.url),
  );
  const runSubprocess = (
    cliArgs: string[],
    stdinText?: string,
    closeStdoutEarly = false,
    cwd?: string,
  ) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const cmdArgs = isDeno
          ? ["run", cliPath, ...cliArgs]
          : [cliPath, ...cliArgs];
        const child = spawn(process.execPath, cmdArgs, {
          stdio: ["pipe", "pipe", "pipe"],
          cwd,
        });
        const stdoutChunks: Uint8Array[] = [];
        const stderrChunks: Uint8Array[] = [];
        child.stdout.on("data", (chunk: Uint8Array) => {
          stdoutChunks.push(chunk);
          if (closeStdoutEarly) {
            child.stdout.destroy();
          }
        });
        child.stderr.on(
          "data",
          (chunk: Uint8Array) => stderrChunks.push(chunk),
        );
        child.stdin.on("error", () => {});
        child.on("error", reject);
        child.on("close", (code) => {
          const decoder = new TextDecoder("utf-8");
          const concat = (chunks: Uint8Array[]) => {
            let total = 0;
            for (const c of chunks) total += c.length;
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              merged.set(c, offset);
              offset += c.length;
            }
            return decoder.decode(merged);
          };
          resolve({
            code,
            stdout: concat(stdoutChunks),
            stderr: concat(stderrChunks),
          });
        });
        if (stdinText != null) {
          child.stdin.end(stdinText);
        } else {
          child.stdin.end();
        }
      },
    );

  // generate >1MB of declaration text containing multi-byte UTF-8 characters
  const line = 'export declare const value: "héllo 🚀 日本語" | number;\n';
  const repeatCount = 22_000;
  const largeInput = line.repeat(repeatCount);
  const expectedOutput = 'export declare const value:"héllo 🚀 日本語"|number;'
    .repeat(repeatCount);

  const largeResult = await runSubprocess([], largeInput);
  assertEquals(largeResult.stderr, "");
  assertEquals(largeResult.code, 0);
  assertEquals(largeResult.stdout, expectedOutput);

  // verify non-zero exit code and clean stderr on invalid CLI arguments
  const errResult = await runSubprocess(["--unknown-flag"]);
  assertEquals(errResult.code, 1);
  assertEquals(errResult.stdout, "");
  assertStringIncludes(errResult.stderr, "Unknown option: --unknown-flag");

  // verify broken stdout pipe (EPIPE) exits cleanly without crashing
  const epipeResult = await runSubprocess([], largeInput, true);
  assertEquals(epipeResult.stderr, "");
  assertEquals(epipeResult.code, 0);

  // verify Node CLI resolves typescript from process.cwd() when installed outside the package tree
  if (!isDeno) {
    const dir = await mkdtemp(join(tmpdir(), "dts-minify-cwd-"));
    try {
      // copy built cli + helpers into an isolated directory with no node_modules
      const isolatedDir = join(dir, "isolated");
      const projectDir = join(dir, "project");
      await mkdir(isolatedDir, { recursive: true });
      await mkdir(join(projectDir, "node_modules", "typescript"), {
        recursive: true,
      });
      const srcDir = fileURLToPath(new URL(".", import.meta.url));
      const isEsm = import.meta.url.includes("/esm/") ||
        import.meta.url.includes("\\esm\\");
      if (isEsm) {
        await writeFile(
          join(isolatedDir, "package.json"),
          JSON.stringify({ type: "module" }),
          "utf8",
        );
      }
      for (const name of ["cli.js", "_cli.js", "mod.js"]) {
        await writeFile(
          join(isolatedDir, name),
          await readFile(join(srcDir, name), "utf8"),
          "utf8",
        );
      }

      // install a minimal typescript shim in projectDir/node_modules/typescript
      const realTsPath = fileURLToPath(
        new URL(
          "../node_modules/typescript/lib/typescript.js",
          import.meta.url,
        ),
      );
      await writeFile(
        join(projectDir, "node_modules", "typescript", "package.json"),
        JSON.stringify({ name: "typescript", main: "index.js" }),
        "utf8",
      );
      await writeFile(
        join(projectDir, "node_modules", "typescript", "index.js"),
        `module.exports = require(${JSON.stringify(realTsPath)});\n`,
        "utf8",
      );

      const isolatedCliPath = join(isolatedDir, "cli.js");
      const cwdResult = await new Promise<
        { code: number | null; stdout: string; stderr: string }
      >((resolve, reject) => {
        const child = spawn(process.execPath, [isolatedCliPath], {
          stdio: ["pipe", "pipe", "pipe"],
          cwd: projectDir,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (d: string) => stdout += d);
        child.stderr.on("data", (d: string) => stderr += d);
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        child.stdin.end("export type FromCwd = 1;\n");
      });
      assertEquals(cwdResult.stderr, "");
      assertEquals(cwdResult.code, 0);
      assertEquals(cwdResult.stdout, "export type FromCwd=1;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

interface MockCliState {
  io: CliIo;
  files: Map<string, string>;
  writtenFiles: string[];
  stdout: string;
  stderr: string;
}

function createMockIo(options?: {
  files?: Record<string, string>;
  stdin?: string;
  isStdinTty?: boolean;
  loadTypeScript?: CliIo["loadTypeScript"];
}): MockCliState {
  const files = new Map(Object.entries(options?.files ?? {}));
  const writtenFiles: string[] = [];
  const state: MockCliState = {
    files,
    writtenFiles,
    stdout: "",
    stderr: "",
    io: {
      readFile(path: string) {
        const content = files.get(path);
        if (content == null) {
          return Promise.reject(new Error(`ENOENT: ${path}`));
        }
        return Promise.resolve(content);
      },
      writeFile(path: string, content: string) {
        files.set(path, content);
        writtenFiles.push(path);
        return Promise.resolve();
      },
      readStdin() {
        return Promise.resolve(options?.stdin ?? "");
      },
      writeStdout(text: string) {
        state.stdout += text;
        return Promise.resolve();
      },
      writeStderr(text: string) {
        state.stderr += text;
        return Promise.resolve();
      },
      isStdinTty: options?.isStdinTty ?? false,
      loadTypeScript: options?.loadTypeScript ?? (() => Promise.resolve(ts)),
    },
  };
  return state;
}
