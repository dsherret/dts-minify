# dts-minify

[![JSR](https://jsr.io/badges/@david/dts-minify)](https://jsr.io/@david/dts-minify)
[![npm version](https://badge.fury.io/js/dts-minify.svg)](https://badge.fury.io/js/dts-minify)
[![CI](https://github.com/dsherret/dts-minify/workflows/CI/badge.svg)](https://github.com/dsherret/dts-minify/actions?query=workflow%3ACI)

Minifies TypeScript declaration files (`.d.ts` files).

Strips:

- Non-essential whitespace and newlines.
- Comments, but keeps triple-slash directives.

## Use Case

This library is useful for minifying declaration files that won't be read by
humans.

## Setup

Deno:

```sh
deno add @david/dts-minify
```

Node:

```sh
npm install dts-minify
```

## Example

```ts
import { createMinifier } from "@david/dts-minify"; // dts-minify on npm
import * as ts from "typescript";

// setup (provide a TS Compiler API object)
const minifier = createMinifier(ts);

// minify
const inputText = `declare class MyClass {
    /**
     * Some description.
     */
    doSomething(value: number): number;
}`;
const minifiedText = minifier.minify(inputText);

console.log(minifiedText);
```

Outputs:

<!-- deno-fmt-ignore -->

```ts
declare class MyClass{doSomething(value:number):number;}
```

### Options

#### `keepJsDocs`

When true, it won't remove the JS docs.

```ts
const minifiedText = minifier.minify(inputText, {
  keepJsDocs: true, // false by default
});
```

Outputs:

<!-- deno-fmt-ignore -->

```ts
declare class MyClass{
/**
 * Some description.
 */doSomething(value:number):number;}
```

## CLI

Deno:

```sh
# run directly
deno run -RW jsr:@david/dts-minify/cli -w path/to/file.d.ts

# or install globally
deno install -g -RW -n dts-minify jsr:@david/dts-minify/cli
```

Node (requires `typescript` to be installed):

```sh
npx dts-minify path/to/file.d.ts
```

### CLI Usage

```sh
# minify a file to stdout
dts-minify input.d.ts

# minify stdin to stdout
dts-minify < input.d.ts

# minify to an output file
dts-minify input.d.ts -o output.d.ts

# overwrite one or more files in place
dts-minify -w file1.d.ts file2.d.ts

# keep JSDoc comments
dts-minify --keep-jsdocs -w file1.d.ts
```
