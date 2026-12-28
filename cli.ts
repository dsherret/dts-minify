/**
 * CLI entrypoint for minifying TypeScript declaration files (`.d.ts`).
 *
 * Run directly with Deno:
 * ```sh
 * deno run -RW jsr:@david/dts-minify/cli -w path/to/file.d.ts
 * ```
 * Or install globally:
 * ```sh
 * deno install -g -RW -n dts-minify jsr:@david/dts-minify/cli
 * ```
 *
 * @module
 */
import process from "node:process";
import { runCli } from "./_cli.ts";

runCli(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
