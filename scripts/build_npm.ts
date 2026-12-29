import { build } from "@deno/dnt";

await build({
  entryPoints: [
    "./mod.ts",
    {
      kind: "bin",
      name: "dts-minify",
      path: "./cli.ts",
    },
  ],
  outDir: "./npm",
  test: true,
  importMap: "./deno.json",
  package: {
    name: "dts-minify",
    version: Deno.args[0],
    description: "Minifier for TypeScript declaration files (.d.ts).",
    author: "David Sherret",
    license: "MIT",
    repository: {
      type: "git",
      url: "git+https://github.com/dsherret/dts-minify.git",
    },
    peerDependencies: {
      typescript: ">=3.0.0",
    },
    peerDependenciesMeta: {
      typescript: {
        optional: true,
      },
    },
  },
  shims: {
    deno: {
      test: "dev",
    },
  },
  postBuild() {
    // keep typescript as an optional peerDependency rather than a required dependency
    const pkgPath = "npm/package.json";
    const pkg = JSON.parse(Deno.readTextFileSync(pkgPath));
    if (pkg.dependencies?.typescript != null) {
      delete pkg.dependencies.typescript;
      if (Object.keys(pkg.dependencies).length === 0) {
        delete pkg.dependencies;
      }
      Deno.writeTextFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
    }

    Deno.copyFileSync("LICENSE", "npm/LICENSE");
    Deno.copyFileSync("README.md", "npm/README.md");
  },
});
