import { assertEquals, assertThrows } from "@std/assert";
import { Project, ts } from "ts-morph";
import { createMinifier, type MinifyOptions } from "./mod.ts";

const minifier = createMinifier(ts);
const project = new Project();

function doTest(
  inputText: string,
  expectedText: string,
  options?: MinifyOptions,
) {
  const result = minifier.minify(inputText, options);
  assertEquals(result, expectedText);

  project.createSourceFile("test.d.ts", result, { overwrite: true });
  assertEquals(
    project.getProgram().getSyntacticDiagnostics().map((d) =>
      d.getMessageText()
    ),
    [],
  );
}

Deno.test("should minify the provided text", () => {
  doTest(
    [
      ` /// <reference lib="none" />\n/// <reference lib="none" />\r\n`,
      "/* asdfasdf */ //testing",
      "/**\n      * Test\n    * asdfa\n */",
      "class Test {\npublic prop: string | undefined; private readonly test: any; }",
      "declare interface   Test  {\nmethod() : void; }",
    ].join("\n"),
    [
      `/// <reference lib="none" />\n`,
      `/// <reference lib="none" />\r\n`,
      "class Test{public prop:string|undefined;private readonly test:any;}",
      "declare interface Test{method():void;}",
    ].join(""),
  );
});

Deno.test("should write a type reference directive on the last line that has no newline", () => {
  doTest(`/// <reference lib="none" />`, `/// <reference lib="none" />`);
});

Deno.test("should keep jsdocs when specified to", () => {
  doTest(
    [
      "/**\n      * Test\n    * asdfa\n */",
      "class Test {}",
    ].join("\n"),
    [
      "/**\n * Test\n * asdfa\n */",
      "class Test{}",
    ].join(""),
    {
      keepJsDocs: true,
    },
  );
});

Deno.test("should preserve newline before jsdocs on subsequent declarations so TypeScript attaches them", () => {
  const input = [
    "declare class MyClass {",
    "    /**",
    "     * Some description.",
    "     */",
    "    doSomething(value: number): number;",
    "}",
  ].join("\n");
  const expected =
    "declare class MyClass{\n/**\n * Some description.\n */doSomething(value:number):number;}";
  doTest(input, expected, { keepJsDocs: true });

  const sf = project.getSourceFileOrThrow("test.d.ts");
  const checker = project.getProgram().getTypeChecker().compilerObject;
  const cls = sf.compilerNode.statements[0] as ts.ClassDeclaration;
  const method = cls.members[0];
  const sym = checker.getSymbolAtLocation(method.name!);
  const doc = sym?.getDocumentationComment(checker).map((p) => p.text).join("");
  assertEquals(doc, "Some description.");
});

Deno.test("should strip empty multiline comment /**/ and preserve blank lines in jsdocs", () => {
  doTest(
    [
      "/**/",
      "/**",
      " * First paragraph.",
      "",
      " * Second paragraph.",
      " */",
      "export type A = 1;",
    ].join("\n"),
    "/**\n * First paragraph.\n\n * Second paragraph.\n */export type A=1;",
    { keepJsDocs: true },
  );
});

Deno.test("should separate with a newline when ASI is probable", () => {
  doTest(
    [
      `interface Test {`,
      "  test(): U",
      "  test2(): U[]",
      "  test3():",
      "U",
      "  asdf(): other;",
      "  test(",
      "    other,",
      "    test2): void",
      "}",
    ].join("\n"),
    [
      `interface Test{`,
      `test():U\n`,
      `test2():U[]\n`,
      `test3():U\n`,
      `asdf():other;`,
      "test(other,test2):void",
      "}",
    ].join(""),
  );
});

Deno.test("should handle ASI before keywords, punctuation, literals, and private identifiers", () => {
  doTest(
    [
      "export interface A {",
      "  a: string",
      "  readonly b: number",
      '  "c-d": boolean',
      "  0: void",
      "  [key: string]: any",
      "  (x: number): void",
      "  <T>(x: T): T",
      "  new (): A",
      "  delete(): void",
      "}",
      "export declare class B {",
      "  x: string",
      "  #priv: number",
      "}",
      'import { x } from "x"',
      'import { y } from "y"',
      "export type C = string",
      "export type D = number",
    ].join("\n"),
    [
      'export interface A{a:string\nreadonly b:number\n"c-d":boolean\n0:void\n[key:string]:any\n(x:number):void\n<T>(x:T):T\nnew():A\ndelete():void}',
      "export declare class B{x:string\n#priv:number}",
      'import{x}from"x"\nimport{y}from"y"\nexport type C=string\nexport type D=number',
    ].join(""),
  );
});

Deno.test("should handle ASI after non-declaration closing braces", () => {
  doTest(
    [
      "export interface T {",
      "  a: { x: number }",
      "  b: string",
      "}",
      "export type A = { x: number }",
      "export type B = string",
      "export { a }",
      "export { b }",
      'import "foo" with { type: "json" }',
      "export type C = number",
    ].join("\n"),
    [
      "export interface T{a:{x:number}\nb:string}",
      "export type A={x:number}\nexport type B=string\nexport{a}\nexport{b}\n",
      'import"foo"with{type:"json"}\nexport type C=number',
    ].join(""),
  );
});

Deno.test("should not insert unnecessary newlines after declaration blocks", () => {
  doTest(
    [
      "export class Foo<T extends { a: number }> {",
      "  x: T;",
      "}",
      'declare module "bar" {',
      "  export const y: number;",
      "}",
      "declare global {",
      "  interface Window {}",
      "}",
      "export interface Baz {}",
    ].join("\n"),
    [
      "export class Foo<T extends{a:number}>{x:T;}",
      'declare module"bar"{export const y:number;}',
      "declare global{interface Window{}}",
      "export interface Baz{}",
    ].join(""),
  );
});

Deno.test("should handle ASI with multiline comments and jsdocs", () => {
  doTest(
    "export interface T { a: string /* multi\nline */ b: number }",
    "export interface T{a:string\nb:number}",
  );
  doTest(
    [
      "export interface T {",
      "  a: string",
      "  /** doc */ b: number",
      "  /** doc2 */",
      "  readonly c: boolean",
      "}",
    ].join("\n"),
    "export interface T{a:string\n/** doc */b:number\n/** doc2 */readonly c:boolean}",
    { keepJsDocs: true },
  );
  doTest(
    [
      "export interface T {",
      "  a: string /** trailing */",
      "  readonly b: number",
      "}",
    ].join("\n"),
    "export interface T{a:string/** trailing */\nreadonly b:number}",
    { keepJsDocs: true },
  );
  doTest(
    "\n/** a *//** b */\nexport type A = 1;",
    "/** a *//** b */export type A=1;",
    { keepJsDocs: true },
  );
  doTest(
    '/// <reference lib="none" />\n\n/** a */ /** b */\nexport type A = 1;',
    '/// <reference lib="none" />\n/** a *//** b */export type A=1;',
    { keepJsDocs: true },
  );
});

Deno.test("should preserve template literal types with substitutions", () => {
  doTest(
    [
      "export type Greeting = `hello ${string} world`;",
      "export type Url = `https://${string}/api // keep /* keep */`;",
      "export type Multi = `a ${string} b ${number} c`;",
      "export type Nested = `a ${`b ${string} c`} d`;",
      "export type WithObject = `prefix ${ { a: string } } suffix`;",
      "export type UUID = `${string}-${string}-${string}-${string}-${string}`;",
      "/** comment after template literal should still be stripped */",
      "export type After = number;",
    ].join("\n"),
    [
      "export type Greeting=`hello ${string} world`;",
      "export type Url=`https://${string}/api // keep /* keep */`;",
      "export type Multi=`a ${string} b ${number} c`;",
      "export type Nested=`a ${`b ${string} c`} d`;",
      "export type WithObject=`prefix ${{a:string}} suffix`;",
      "export type UUID=`${string}-${string}-${string}-${string}-${string}`;",
      "export type After=number;",
    ].join(""),
  );
});

Deno.test("should separate adjacent tokens that would merge", () => {
  doTest(
    [
      "export type A<X extends 1> = X;",
      "export type B<X extends 1n> = X;",
      "export type C = 1 extends number ? true : false;",
      "export type D = 1n extends bigint ? true : false;",
      "export type E = 1.5 extends number ? 1 : 0;",
      "export interface F { readonly 0: string; }",
      "export declare class G { public 1: string; }",
      "export declare enum H { A = - -1, B = + +1 }",
      "export interface Sub extends Base< <T>(x: T) => T > {}",
      "export type FnTypeQuery = typeof foo< <T>(x: T) => T >;",
    ].join("\n"),
    [
      "export type A<X extends 1>=X;",
      "export type B<X extends 1n>=X;",
      "export type C=1 extends number?true:false;",
      "export type D=1n extends bigint?true:false;",
      "export type E=1.5 extends number?1:0;",
      "export interface F{readonly 0:string;}",
      "export declare class G{public 1:string;}",
      "export declare enum H{A=- -1,B=+ +1}",
      "export interface Sub extends Base< <T>(x:T)=>T>{}",
      "export type FnTypeQuery=typeof foo< <T>(x:T)=>T>;",
    ].join(""),
  );
  doTest(
    "export declare enum E { A = 1 / /** doc */ 2 }",
    "export declare enum E{A=1/ /** doc */2}",
    { keepJsDocs: true },
  );
});

Deno.test("should properly handle triple-slash directives and non-directive comments", () => {
  doTest(
    [
      '/// <reference path="./a.d.ts" />',
      '/// <reference types="node" resolution-mode="import" />',
      '/// <reference no-default-lib="true"/>',
      '/// <amd-module name="Foo"/>',
      '/// <amd-dependency path="bar"/>',
      "/// note: a < b",
      '//// <reference lib="none" />',
      "",
      'export type A = 1; /// <reference lib="none" />',
      "export type B = 2;",
    ].join("\n"),
    [
      '/// <reference path="./a.d.ts" />\n',
      '/// <reference types="node" resolution-mode="import" />\n',
      '/// <reference no-default-lib="true"/>\n',
      '/// <amd-module name="Foo"/>\n',
      '/// <amd-dependency path="bar"/>\n',
      "export type A=1;export type B=2;",
    ].join(""),
  );

  doTest(
    [
      "/** header */",
      '/// <reference lib="none" />',
      "",
      "foo;",
    ].join("\n"),
    '/** header */\n/// <reference lib="none" />\nfoo;',
    { keepJsDocs: true },
  );

  // triple-slash directives after code are ignored by TypeScript and stripped
  doTest(
    [
      'export type A = 1; /** doc */ /// <reference lib="none" />',
      '/// <reference lib="none" />',
      "export type B = 2;",
    ].join("\n"),
    "export type A=1;/** doc */export type B=2;",
    { keepJsDocs: true },
  );
});

Deno.test("should handle Unicode line terminators (\\u2028 and \\u2029)", () => {
  doTest(
    '/// <reference lib="none" />\u2028export type A = 1\u2028export type B = 2\u2029export type C = 3',
    '/// <reference lib="none" />\nexport type A=1\nexport type B=2\nexport type C=3',
  );
  doTest(
    "declare class A {\u2028/** doc */\u2028foo(): void;\u2028}",
    "declare class A{\n/** doc */foo():void;}",
    { keepJsDocs: true },
  );
});

Deno.test("should not emit leading newlines or break on shebang trivia", () => {
  doTest("// leading comment\nfoo;", "foo;");
  doTest("\n\nfoo;", "foo;");
  doTest(
    "#!/usr/bin/env node\nexport const x: number;",
    "export const x:number;",
  );
});

Deno.test("should clear scanner text after minifying and support pre-TS-5.0 scanner getters", () => {
  const setTextCalls: (string | undefined)[] = [];
  let shouldThrow = false;
  const wrappedTs = {
    ScriptTarget: ts.ScriptTarget,
    LanguageVariant: ts.LanguageVariant,
    SyntaxKind: ts.SyntaxKind,
    createScanner(
      languageVersion: number,
      skipTrivia: boolean,
      languageVariant?: number,
    ) {
      const inner = ts.createScanner(
        languageVersion,
        skipTrivia,
        languageVariant,
      );
      return {
        scan: () => {
          if (shouldThrow) {
            throw new Error("scan failure");
          }
          return inner.scan();
        },
        setText: (
          text: string | undefined,
          start?: number,
          length?: number,
        ) => {
          setTextCalls.push(text);
          inner.setText(text, start, length);
        },
        hasPrecedingLineBreak: () => inner.hasPrecedingLineBreak(),
        reScanTemplateToken: (isTaggedTemplate: boolean) =>
          inner.reScanTemplateToken(isTaggedTemplate),
        getStartPos: () => inner.getStartPos(),
        getTokenPos: () => inner.getTokenPos(),
        getTextPos: () => inner.getTextPos(),
      };
    },
  };

  const customMinifier = createMinifier(wrappedTs);
  assertEquals(
    customMinifier.minify("export type A = 1\u2028export type B = 2"),
    "export type A=1\nexport type B=2",
  );
  assertEquals(setTextCalls, [
    "export type A = 1\u2028export type B = 2",
    undefined,
  ]);

  setTextCalls.length = 0;
  shouldThrow = true;
  assertThrows(
    () => customMinifier.minify("export type C = 3;"),
    Error,
    "scan failure",
  );
  assertEquals(setTextCalls, ["export type C = 3;", undefined]);
});
