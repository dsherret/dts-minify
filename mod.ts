/**
 * Minifies TypeScript declaration files.
 * @remarks Use `createMinifier` to create a minifier.
 */
export interface Minifier {
  /**
   * Removes non-essential whitespace, newlines, and comments from the provided text.
   * @param text - Text to minify.
   * @param options - Options for minifying.
   */
  minify(text: string, options?: MinifyOptions): string;
}

/** Options for minifying. */
export interface MinifyOptions {
  /**
   * Does not remove the JS docs when true.
   * @default false
   */
  keepJsDocs?: boolean;
}

const newLineCharCode = "\n".charCodeAt(0);
const carriageReturnCharCode = "\r".charCodeAt(0);
const lineSeparatorCharCode = 0x2028;
const paragraphSeparatorCharCode = 0x2029;
const jsDocIndentRegex = /^[ \t]+\*/mg;
const tripleSlashDirectiveRegex =
  /^\/\/\/\s*<(?:reference|amd-dependency|amd-module)\s+(?:[^'">]|'[^']*'|"[^"]*")*\/>/i;
const lineBreakRegex = /[\r\n\u2028\u2029]/;

// todo: type the `ts` import (maybe with a local type that defines the expected compiler API structure)

/** Creates a minifier that should be stored and then used to minify one or more files. */
export function createMinifier(ts: any): Minifier {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /* skipTrivia */ false,
    ts.LanguageVariant.Standard,
  );

  return {
    minify,
  };

  function minify(fileText: string, options?: MinifyOptions) {
    const keepJsDocs = options?.keepJsDocs ?? false;
    let result = "";
    let lastWrittenToken: number | undefined;
    let lastSignificantToken: number | undefined;
    let lastClosedDeclarationBlock = false;
    let lastHadSeparatingNewLine = false;
    let hasNewLineSinceLastSignificantToken = false;
    const templateBraceDepths: number[] = [];
    const braceIsDeclarationStack: boolean[] = [];

    scanner.setText(fileText);

    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
      // TypeScript's scanner silently skips \u2028 and \u2029 even when skipTrivia is false
      if (
        scanner.getStartPos() < scanner.getTokenPos() &&
        scanner.hasPrecedingLineBreak()
      ) {
        lastHadSeparatingNewLine = true;
      }

      let currentToken = scanner.getToken();
      switch (currentToken) {
        case ts.SyntaxKind.NewLineTrivia:
          lastHadSeparatingNewLine = true;
          break;
        case ts.SyntaxKind.WhitespaceTrivia:
        case ts.SyntaxKind.ShebangTrivia:
          break;
        case ts.SyntaxKind.SingleLineCommentTrivia:
          if (isTripleSlashDirective()) {
            writeSingleLineComment();
            lastHadSeparatingNewLine = false;
          }
          break;
        case ts.SyntaxKind.MultiLineCommentTrivia:
          if (keepJsDocs && isJsDoc()) {
            writeJsDoc();
          } else if (
            !lastHadSeparatingNewLine &&
            lineBreakRegex.test(scanner.getTokenText())
          ) {
            // a multiline comment containing a line terminator counts as a newline for ASI
            lastHadSeparatingNewLine = true;
          }
          break;
        default: {
          if (currentToken === ts.SyntaxKind.TemplateHead) {
            templateBraceDepths.push(0);
          } else if (currentToken === ts.SyntaxKind.OpenBraceToken) {
            if (templateBraceDepths.length > 0) {
              templateBraceDepths[templateBraceDepths.length - 1]++;
            }
            braceIsDeclarationStack.push(
              isDeclarationBlockBeforeBrace(lastSignificantToken),
            );
          } else if (currentToken === ts.SyntaxKind.CloseBraceToken) {
            if (templateBraceDepths.length > 0) {
              const topIndex = templateBraceDepths.length - 1;
              if (templateBraceDepths[topIndex] === 0) {
                currentToken = scanner.reScanTemplateToken(
                  /* isTaggedTemplate */ false,
                );
                if (currentToken !== ts.SyntaxKind.TemplateMiddle) {
                  templateBraceDepths.pop();
                }
              } else {
                templateBraceDepths[topIndex]--;
                lastClosedDeclarationBlock = braceIsDeclarationStack.pop() ??
                  false;
              }
            } else {
              lastClosedDeclarationBlock = braceIsDeclarationStack.pop() ??
                false;
            }
          }

          // use a newline where ASI is probable
          if (
            lastHadSeparatingNewLine &&
            lastSignificantToken != null &&
            !hasNewLineSinceLastSignificantToken &&
            !wasLastWrittenNewLine() &&
            !cannotEndStatement(lastSignificantToken) &&
            !(lastSignificantToken === ts.SyntaxKind.CloseBraceToken &&
              lastClosedDeclarationBlock) &&
            !cannotStartStatement(currentToken)
          ) {
            result += "\n";
          }

          writeText(scanner.getTokenText(), currentToken);
          lastSignificantToken = currentToken;
          lastHadSeparatingNewLine = false;
          hasNewLineSinceLastSignificantToken = false;
        }
      }
    }

    return result;

    function isTripleSlashDirective() {
      // TypeScript only recognizes triple-slash directives at the top of a file
      if (lastSignificantToken != null) {
        return false;
      }
      const tokenText = scanner.getTokenText();
      return tripleSlashDirectiveRegex.test(tokenText);
    }

    function writeSingleLineComment() {
      if (result.length > 0 && !wasLastWrittenNewLine()) {
        result += "\n";
      }
      writeText(scanner.getTokenText(), ts.SyntaxKind.SingleLineCommentTrivia);

      const nextPos = scanner.getTextPos();
      if (nextPos >= fileText.length) {
        return;
      }

      const nextCharCode = fileText.charCodeAt(nextPos);
      if (
        nextCharCode === lineSeparatorCharCode ||
        nextCharCode === paragraphSeparatorCharCode
      ) {
        result += "\n";
        lastWrittenToken = ts.SyntaxKind.NewLineTrivia;
        hasNewLineSinceLastSignificantToken = true;
        return;
      }

      // write out the next newline as-is (ex. write \n or \r\n)
      const nextToken = scanner.scan();
      if (nextToken === ts.SyntaxKind.NewLineTrivia) {
        writeText(scanner.getTokenText(), nextToken);
        hasNewLineSinceLastSignificantToken = true;
      } else if (nextToken !== ts.SyntaxKind.EndOfFileToken) {
        throw new Error(
          `Unexpected scenario where the token after a comment was a ${nextToken}.`,
        );
      }
    }

    function isJsDoc() {
      const tokenText = scanner.getTokenText();
      return tokenText.startsWith("/**") && tokenText.length >= 5 &&
        tokenText[3] !== "/";
    }

    function writeJsDoc() {
      // TypeScript ignores leading JSDoc comments that share a line with a prior token
      if (
        lastHadSeparatingNewLine && result.length > 0 &&
        !wasLastWrittenNewLine()
      ) {
        result += "\n";
        lastHadSeparatingNewLine = false;
        hasNewLineSinceLastSignificantToken = true;
      }
      const tokenText = scanner.getTokenText();
      if (lineBreakRegex.test(tokenText)) {
        hasNewLineSinceLastSignificantToken = true;
      }
      writeText(
        tokenText.replace(jsDocIndentRegex, " *"),
        ts.SyntaxKind.MultiLineCommentTrivia,
      );
    }

    function writeText(text: string, token: number) {
      // ensure two tokens that would merge into a single token are separated by a space
      if (
        lastWrittenToken != null &&
        !wasLastWrittenNewLine() &&
        needsSpaceBetween(lastWrittenToken, token)
      ) {
        result += " ";
      }

      result += text;
      lastWrittenToken = token;
    }

    function wasLastWrittenNewLine() {
      if (result.length === 0) {
        return false;
      }
      const charCode = result.charCodeAt(result.length - 1);
      return charCode === newLineCharCode ||
        charCode === carriageReturnCharCode;
    }
  }

  function needsSpaceBetween(prev: number, curr: number) {
    if (
      (isWordLikeToken(prev) || prev === ts.SyntaxKind.PrivateIdentifier) &&
      isWordLikeToken(curr)
    ) {
      return true;
    }
    if (
      prev === ts.SyntaxKind.PlusToken || prev === ts.SyntaxKind.PlusPlusToken
    ) {
      return curr === ts.SyntaxKind.PlusToken ||
        curr === ts.SyntaxKind.PlusPlusToken;
    }
    if (
      prev === ts.SyntaxKind.MinusToken ||
      prev === ts.SyntaxKind.MinusMinusToken
    ) {
      return curr === ts.SyntaxKind.MinusToken ||
        curr === ts.SyntaxKind.MinusMinusToken;
    }
    if (prev === ts.SyntaxKind.LessThanToken) {
      return (
        curr === ts.SyntaxKind.LessThanToken ||
        curr === ts.SyntaxKind.LessThanLessThanToken ||
        curr === ts.SyntaxKind.LessThanEqualsToken ||
        curr === ts.SyntaxKind.LessThanLessThanEqualsToken ||
        curr === ts.SyntaxKind.EqualsToken
      );
    }
    if (prev === ts.SyntaxKind.SlashToken) {
      return (
        curr === ts.SyntaxKind.SlashToken ||
        curr === ts.SyntaxKind.AsteriskToken ||
        curr === ts.SyntaxKind.MultiLineCommentTrivia ||
        curr === ts.SyntaxKind.SingleLineCommentTrivia
      );
    }
    return false;
  }

  function isWordLikeToken(token: number) {
    if (
      token >= ts.SyntaxKind.FirstKeyword && token <= ts.SyntaxKind.LastKeyword
    ) {
      return true;
    }
    return (
      token === ts.SyntaxKind.Identifier ||
      token === ts.SyntaxKind.NumericLiteral ||
      token === ts.SyntaxKind.BigIntLiteral
    );
  }

  function isDeclarationBlockBeforeBrace(token: number | undefined) {
    return (
      token === ts.SyntaxKind.Identifier ||
      token === ts.SyntaxKind.StringLiteral ||
      token === ts.SyntaxKind.GreaterThanToken ||
      token === ts.SyntaxKind.ClassKeyword ||
      (ts.SyntaxKind.GlobalKeyword != null &&
        token === ts.SyntaxKind.GlobalKeyword)
    );
  }

  function cannotEndStatement(token: number) {
    switch (token) {
      case ts.SyntaxKind.SemicolonToken:
      case ts.SyntaxKind.OpenBraceToken:
      case ts.SyntaxKind.OpenParenToken:
      case ts.SyntaxKind.OpenBracketToken:
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.ColonToken:
      case ts.SyntaxKind.EqualsToken:
      case ts.SyntaxKind.EqualsGreaterThanToken:
      case ts.SyntaxKind.BarToken:
      case ts.SyntaxKind.AmpersandToken:
      case ts.SyntaxKind.DotToken:
      case ts.SyntaxKind.DotDotDotToken:
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle:
        return true;
      default:
        return false;
    }
  }

  function cannotStartStatement(token: number) {
    switch (token) {
      case ts.SyntaxKind.CloseBraceToken:
      case ts.SyntaxKind.CloseParenToken:
      case ts.SyntaxKind.CloseBracketToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.SemicolonToken:
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.ColonToken:
      case ts.SyntaxKind.QuestionToken:
      case ts.SyntaxKind.EqualsToken:
      case ts.SyntaxKind.EqualsGreaterThanToken:
      case ts.SyntaxKind.BarToken:
      case ts.SyntaxKind.AmpersandToken:
      case ts.SyntaxKind.DotToken:
      case ts.SyntaxKind.OpenBraceToken:
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail:
        return true;
      default:
        return false;
    }
  }
}
