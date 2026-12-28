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

/** Minimal TypeScript compiler API required by {@link createMinifier}. */
export interface TypeScriptCompilerApi {
  readonly ScriptTarget: {
    readonly Latest: number;
  };
  readonly LanguageVariant: {
    readonly Standard: number;
  };
  readonly SyntaxKind: {
    readonly EndOfFileToken: number;
    readonly NewLineTrivia: number;
    readonly WhitespaceTrivia: number;
    readonly SingleLineCommentTrivia: number;
    readonly MultiLineCommentTrivia: number;
    readonly ShebangTrivia?: number;
    readonly Identifier: number;
    readonly PrivateIdentifier?: number;
    readonly NumericLiteral: number;
    readonly BigIntLiteral?: number;
    readonly StringLiteral: number;
    readonly TemplateHead: number;
    readonly TemplateMiddle: number;
    readonly TemplateTail: number;
    readonly OpenBraceToken: number;
    readonly CloseBraceToken: number;
    readonly OpenParenToken: number;
    readonly CloseParenToken: number;
    readonly OpenBracketToken: number;
    readonly CloseBracketToken: number;
    readonly SemicolonToken: number;
    readonly CommaToken: number;
    readonly ColonToken: number;
    readonly QuestionToken: number;
    readonly EqualsToken: number;
    readonly EqualsGreaterThanToken: number;
    readonly BarToken: number;
    readonly AmpersandToken: number;
    readonly DotToken: number;
    readonly DotDotDotToken: number;
    readonly LessThanToken: number;
    readonly LessThanLessThanToken: number;
    readonly LessThanEqualsToken: number;
    readonly LessThanLessThanEqualsToken: number;
    readonly GreaterThanToken: number;
    readonly PlusToken: number;
    readonly PlusPlusToken: number;
    readonly MinusToken: number;
    readonly MinusMinusToken: number;
    readonly SlashToken: number;
    readonly AsteriskToken: number;
    readonly ClassKeyword: number;
    readonly GlobalKeyword?: number;
    readonly FirstKeyword: number;
    readonly LastKeyword: number;
  };
  createScanner(
    languageVersion: number,
    skipTrivia: boolean,
    languageVariant?: number,
  ): TypeScriptScanner;
}

/** Minimal TypeScript scanner API required by {@link createMinifier}. */
export interface TypeScriptScanner {
  scan(): number;
  setText(text: string | undefined, start?: number, length?: number): void;
  hasPrecedingLineBreak(): boolean;
  reScanTemplateToken(isTaggedTemplate: boolean): number;
  getTokenFullStart?(): number;
  getStartPos?(): number;
  getTokenStart?(): number;
  getTokenPos?(): number;
  getTokenEnd?(): number;
  getTextPos?(): number;
}

const newLineCharCode = 10; // "\n"
const carriageReturnCharCode = 13; // "\r"
const spaceCharCode = 32; // " "
const asteriskCharCode = 42; // "*"
const slashCharCode = 47; // "/"
const lineSeparatorCharCode = 0x2028;
const paragraphSeparatorCharCode = 0x2029;
const jsDocIndentRegex = /^[ \t]+\*/mg;
const tripleSlashDirectiveRegex =
  /^\/\/\/\s*<(?:reference|amd-dependency|amd-module)\s+(?:[^'">]|'[^']*'|"[^"]*")*\/>/i;

const FLAG_WORD_START = 1;
const FLAG_WORD_END = 2;
const FLAG_CANNOT_END_STMT = 4;
const FLAG_CANNOT_START_STMT = 8;
const FLAG_DECL_BEFORE_BRACE = 16;

/** Creates a minifier that should be stored and then used to minify one or more files. */
export function createMinifier(ts: TypeScriptCompilerApi): Minifier {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /* skipTrivia */ false,
    ts.LanguageVariant.Standard,
  );

  // support both TS 5+ token position methods and pre-5.0 aliases
  const getTokenFullStart = scanner.getTokenFullStart != null
    ? () => scanner.getTokenFullStart!()
    : () => scanner.getStartPos!();
  const getTokenStart = scanner.getTokenStart != null
    ? () => scanner.getTokenStart!()
    : () => scanner.getTokenPos!();
  const getTokenEnd = scanner.getTokenEnd != null
    ? () => scanner.getTokenEnd!()
    : () => scanner.getTextPos!();

  const SK = ts.SyntaxKind;
  const EndOfFileToken = SK.EndOfFileToken;
  const NewLineTrivia = SK.NewLineTrivia;
  const WhitespaceTrivia = SK.WhitespaceTrivia;
  const SingleLineCommentTrivia = SK.SingleLineCommentTrivia;
  const MultiLineCommentTrivia = SK.MultiLineCommentTrivia;
  const ShebangTrivia = SK.ShebangTrivia ?? -1;
  const TemplateHead = SK.TemplateHead;
  const TemplateMiddle = SK.TemplateMiddle;
  const OpenBraceToken = SK.OpenBraceToken;
  const CloseBraceToken = SK.CloseBraceToken;
  const EqualsToken = SK.EqualsToken;
  const LessThanToken = SK.LessThanToken;
  const LessThanLessThanToken = SK.LessThanLessThanToken;
  const LessThanEqualsToken = SK.LessThanEqualsToken;
  const LessThanLessThanEqualsToken = SK.LessThanLessThanEqualsToken;
  const PlusToken = SK.PlusToken;
  const PlusPlusToken = SK.PlusPlusToken;
  const MinusToken = SK.MinusToken;
  const MinusMinusToken = SK.MinusMinusToken;
  const SlashToken = SK.SlashToken;
  const AsteriskToken = SK.AsteriskToken;

  const flags = buildTokenFlags(SK);
  const templateBraceDepths: number[] = [];
  const braceIsDeclarationStack: boolean[] = [];

  return {
    minify,
  };

  function minify(fileText: string, options?: MinifyOptions): string {
    const keepJsDocs = options?.keepJsDocs ?? false;
    let result = "";
    let sliceStart = 0;
    let sliceEnd = 0;
    let hasOutput = false;
    let lastWrittenWasNewLine = false;
    let lastWrittenToken = -1;
    let lastSignificantToken = -1;
    let lastClosedDeclarationBlock = false;
    let lastHadSeparatingNewLine = false;
    let hasNewLineSinceLastSignificantToken = false;
    templateBraceDepths.length = 0;
    braceIsDeclarationStack.length = 0;

    scanner.setText(fileText);
    try {
      let currentToken = scanner.scan();
      while (currentToken !== EndOfFileToken) {
        if (currentToken === NewLineTrivia) {
          lastHadSeparatingNewLine = true;
          currentToken = scanner.scan();
          continue;
        }
        // TypeScript's scanner silently skips \u2028 and \u2029 even when skipTrivia is false
        if (
          !lastHadSeparatingNewLine &&
          scanner.hasPrecedingLineBreak() &&
          getTokenFullStart() < getTokenStart()
        ) {
          lastHadSeparatingNewLine = true;
        }

        if (currentToken === WhitespaceTrivia) {
          currentToken = scanner.scan();
          continue;
        }
        if (currentToken === ShebangTrivia) {
          currentToken = scanner.scan();
          continue;
        }

        if (currentToken === SingleLineCommentTrivia) {
          // TypeScript only recognizes triple-slash directives at the top of a file
          if (lastSignificantToken === -1) {
            const start = getTokenStart();
            const end = getTokenEnd();
            if (
              end - start >= 16 &&
              fileText.charCodeAt(start + 2) === slashCharCode &&
              tripleSlashDirectiveRegex.test(fileText.slice(start, end))
            ) {
              if (hasOutput && !lastWrittenWasNewLine) {
                if (sliceEnd > sliceStart) {
                  result += fileText.slice(sliceStart, sliceEnd);
                  sliceStart = sliceEnd;
                }
                result += "\n";
                lastWrittenWasNewLine = true;
                hasNewLineSinceLastSignificantToken = true;
              }

              if (sliceEnd > sliceStart && sliceEnd === start) {
                sliceEnd = end;
              } else {
                if (sliceEnd > sliceStart) {
                  result += fileText.slice(sliceStart, sliceEnd);
                }
                sliceStart = start;
                sliceEnd = end;
              }
              hasOutput = true;
              lastWrittenWasNewLine = false;
              lastWrittenToken = SingleLineCommentTrivia;

              if (end >= fileText.length) {
                lastHadSeparatingNewLine = false;
                break;
              }

              const nextCharCode = fileText.charCodeAt(end);
              if (
                nextCharCode === lineSeparatorCharCode ||
                nextCharCode === paragraphSeparatorCharCode
              ) {
                if (sliceEnd > sliceStart) {
                  result += fileText.slice(sliceStart, sliceEnd);
                  sliceStart = sliceEnd;
                }
                result += "\n";
                lastWrittenWasNewLine = true;
                lastWrittenToken = NewLineTrivia;
                hasNewLineSinceLastSignificantToken = true;
                lastHadSeparatingNewLine = false;
                currentToken = scanner.scan();
                continue;
              }

              // write out the next newline as-is (ex. write \n or \r\n)
              const nextToken = scanner.scan();
              if (nextToken === NewLineTrivia) {
                const nlStart = getTokenStart();
                const nlEnd = getTokenEnd();
                if (sliceEnd > sliceStart && sliceEnd === nlStart) {
                  sliceEnd = nlEnd;
                } else {
                  if (sliceEnd > sliceStart) {
                    result += fileText.slice(sliceStart, sliceEnd);
                  }
                  sliceStart = nlStart;
                  sliceEnd = nlEnd;
                }
                lastWrittenWasNewLine = true;
                lastWrittenToken = NewLineTrivia;
                hasNewLineSinceLastSignificantToken = true;
                lastHadSeparatingNewLine = false;
              } else if (nextToken === EndOfFileToken) {
                lastHadSeparatingNewLine = false;
                break;
              } else {
                throw new Error(
                  `Unexpected scenario where the token after a comment was a ${nextToken}.`,
                );
              }
            }
          }
          currentToken = scanner.scan();
          continue;
        }

        if (currentToken === MultiLineCommentTrivia) {
          if (keepJsDocs || !lastHadSeparatingNewLine) {
            const start = getTokenStart();
            const end = getTokenEnd();
            if (
              keepJsDocs &&
              end - start >= 5 &&
              fileText.charCodeAt(start + 2) === asteriskCharCode &&
              fileText.charCodeAt(start + 3) !== slashCharCode
            ) {
              const hasInternalLineBreak = containsLineBreak(
                fileText,
                start,
                end,
              );
              let sepCharCode = 0;
              // TypeScript ignores leading JSDoc comments that share a line with a prior token
              if (
                lastHadSeparatingNewLine && hasOutput && !lastWrittenWasNewLine
              ) {
                sepCharCode = newLineCharCode;
                hasNewLineSinceLastSignificantToken = true;
              } else if (
                !lastWrittenWasNewLine &&
                lastWrittenToken >= 0 &&
                needsSpaceBetween(lastWrittenToken, MultiLineCommentTrivia)
              ) {
                sepCharCode = spaceCharCode;
              }

              if (
                !hasInternalLineBreak &&
                sliceEnd > sliceStart &&
                ((sepCharCode === 0 && sliceEnd === start) ||
                  (sepCharCode !== 0 &&
                    sliceEnd === start - 1 &&
                    fileText.charCodeAt(sliceEnd) === sepCharCode))
              ) {
                sliceEnd = end;
              } else {
                if (sliceEnd > sliceStart) {
                  result += fileText.slice(sliceStart, sliceEnd);
                  sliceStart = sliceEnd;
                }
                if (sepCharCode === newLineCharCode) {
                  result += "\n";
                } else if (sepCharCode === spaceCharCode) {
                  result += " ";
                }
                if (hasInternalLineBreak) {
                  result += fileText.slice(start, end).replace(
                    jsDocIndentRegex,
                    " *",
                  );
                } else {
                  sliceStart = start;
                  sliceEnd = end;
                }
              }

              if (hasInternalLineBreak) {
                hasNewLineSinceLastSignificantToken = true;
              }
              hasOutput = true;
              lastWrittenWasNewLine = false;
              lastWrittenToken = MultiLineCommentTrivia;
              lastHadSeparatingNewLine = false;
            } else if (
              !lastHadSeparatingNewLine &&
              containsLineBreak(fileText, start, end)
            ) {
              // a multiline comment containing a line terminator counts as a newline for ASI
              lastHadSeparatingNewLine = true;
            }
          }
          currentToken = scanner.scan();
          continue;
        }

        if (currentToken === TemplateHead) {
          templateBraceDepths.push(0);
        } else if (currentToken === OpenBraceToken) {
          if (templateBraceDepths.length > 0) {
            templateBraceDepths[templateBraceDepths.length - 1]++;
          }
          braceIsDeclarationStack.push(
            lastSignificantToken >= 0 &&
              (flags[lastSignificantToken] & FLAG_DECL_BEFORE_BRACE) !== 0,
          );
        } else if (currentToken === CloseBraceToken) {
          if (templateBraceDepths.length > 0) {
            const topIndex = templateBraceDepths.length - 1;
            if (templateBraceDepths[topIndex] === 0) {
              currentToken = scanner.reScanTemplateToken(
                /* isTaggedTemplate */ false,
              );
              if (currentToken !== TemplateMiddle) {
                templateBraceDepths.pop();
              }
            } else {
              templateBraceDepths[topIndex]--;
              lastClosedDeclarationBlock = braceIsDeclarationStack.pop() ??
                false;
            }
          } else {
            lastClosedDeclarationBlock = braceIsDeclarationStack.pop() ?? false;
          }
        }

        const start = getTokenStart();
        const end = getTokenEnd();

        // use a newline where ASI is probable
        if (
          lastHadSeparatingNewLine &&
          lastSignificantToken >= 0 &&
          !hasNewLineSinceLastSignificantToken &&
          !lastWrittenWasNewLine &&
          (flags[lastSignificantToken] & FLAG_CANNOT_END_STMT) === 0 &&
          !(lastSignificantToken === CloseBraceToken &&
            lastClosedDeclarationBlock) &&
          (flags[currentToken] & FLAG_CANNOT_START_STMT) === 0
        ) {
          if (
            sliceEnd > sliceStart &&
            sliceEnd === start - 1 &&
            fileText.charCodeAt(sliceEnd) === newLineCharCode
          ) {
            sliceEnd = end;
          } else {
            if (sliceEnd > sliceStart) {
              result += fileText.slice(sliceStart, sliceEnd);
            }
            result += "\n";
            sliceStart = start;
            sliceEnd = end;
          }
        } else if (
          !lastWrittenWasNewLine &&
          lastWrittenToken >= 0 &&
          needsSpaceBetween(lastWrittenToken, currentToken)
        ) {
          if (
            sliceEnd > sliceStart &&
            sliceEnd === start - 1 &&
            fileText.charCodeAt(sliceEnd) === spaceCharCode
          ) {
            sliceEnd = end;
          } else {
            if (sliceEnd > sliceStart) {
              result += fileText.slice(sliceStart, sliceEnd);
            }
            result += " ";
            sliceStart = start;
            sliceEnd = end;
          }
        } else if (sliceEnd > sliceStart && sliceEnd === start) {
          sliceEnd = end;
        } else {
          if (sliceEnd > sliceStart) {
            result += fileText.slice(sliceStart, sliceEnd);
          }
          sliceStart = start;
          sliceEnd = end;
        }

        hasOutput = true;
        lastWrittenWasNewLine = false;
        lastWrittenToken = currentToken;
        lastSignificantToken = currentToken;
        lastHadSeparatingNewLine = false;
        hasNewLineSinceLastSignificantToken = false;
        currentToken = scanner.scan();
      }

      if (sliceEnd > sliceStart) {
        result += fileText.slice(sliceStart, sliceEnd);
      }
      return result;
    } finally {
      // release reference to fileText on reused minifier instances
      scanner.setText(undefined);
      templateBraceDepths.length = 0;
      braceIsDeclarationStack.length = 0;
    }
  }

  function needsSpaceBetween(prev: number, curr: number): boolean {
    if (
      (flags[prev] & FLAG_WORD_END) !== 0 &&
      (flags[curr] & FLAG_WORD_START) !== 0
    ) {
      return true;
    }
    if (prev === PlusToken || prev === PlusPlusToken) {
      return curr === PlusToken || curr === PlusPlusToken;
    }
    if (prev === MinusToken || prev === MinusMinusToken) {
      return curr === MinusToken || curr === MinusMinusToken;
    }
    if (prev === LessThanToken) {
      return (
        curr === LessThanToken ||
        curr === LessThanLessThanToken ||
        curr === LessThanEqualsToken ||
        curr === LessThanLessThanEqualsToken ||
        curr === EqualsToken
      );
    }
    if (prev === SlashToken) {
      return (
        curr === SlashToken ||
        curr === AsteriskToken ||
        curr === MultiLineCommentTrivia ||
        curr === SingleLineCommentTrivia
      );
    }
    return false;
  }
}

function buildTokenFlags(
  syntaxKind: TypeScriptCompilerApi["SyntaxKind"],
): Uint8Array {
  const privateIdentifier = syntaxKind.PrivateIdentifier ?? -1;
  const bigIntLiteral = syntaxKind.BigIntLiteral ?? -1;
  const globalKeyword = syntaxKind.GlobalKeyword ?? -1;
  const maxKind = Math.max(
    syntaxKind.LastKeyword,
    syntaxKind.Identifier,
    privateIdentifier,
    syntaxKind.NumericLiteral,
    bigIntLiteral,
    syntaxKind.StringLiteral,
    syntaxKind.TemplateHead,
    syntaxKind.TemplateMiddle,
    syntaxKind.TemplateTail,
    syntaxKind.OpenBraceToken,
    syntaxKind.CloseBraceToken,
    syntaxKind.OpenParenToken,
    syntaxKind.CloseParenToken,
    syntaxKind.OpenBracketToken,
    syntaxKind.CloseBracketToken,
    syntaxKind.SemicolonToken,
    syntaxKind.CommaToken,
    syntaxKind.ColonToken,
    syntaxKind.QuestionToken,
    syntaxKind.EqualsToken,
    syntaxKind.EqualsGreaterThanToken,
    syntaxKind.BarToken,
    syntaxKind.AmpersandToken,
    syntaxKind.DotToken,
    syntaxKind.DotDotDotToken,
    syntaxKind.LessThanToken,
    syntaxKind.GreaterThanToken,
    syntaxKind.ClassKeyword,
    globalKeyword,
    syntaxKind.EndOfFileToken,
  ) + 1;
  const table = new Uint8Array(maxKind);

  table[syntaxKind.Identifier] |= FLAG_WORD_START | FLAG_WORD_END |
    FLAG_DECL_BEFORE_BRACE;
  if (privateIdentifier >= 0) {
    table[privateIdentifier] |= FLAG_WORD_END;
  }
  table[syntaxKind.NumericLiteral] |= FLAG_WORD_START | FLAG_WORD_END;
  if (bigIntLiteral >= 0) {
    table[bigIntLiteral] |= FLAG_WORD_START | FLAG_WORD_END;
  }
  table[syntaxKind.StringLiteral] |= FLAG_DECL_BEFORE_BRACE;
  table[syntaxKind.GreaterThanToken] |= FLAG_DECL_BEFORE_BRACE |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.ClassKeyword] |= FLAG_DECL_BEFORE_BRACE;
  if (globalKeyword >= 0) {
    table[globalKeyword] |= FLAG_DECL_BEFORE_BRACE;
  }

  for (let k = syntaxKind.FirstKeyword; k <= syntaxKind.LastKeyword; k++) {
    table[k] |= FLAG_WORD_START | FLAG_WORD_END;
  }

  table[syntaxKind.SemicolonToken] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.OpenBraceToken] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.OpenParenToken] |= FLAG_CANNOT_END_STMT;
  table[syntaxKind.OpenBracketToken] |= FLAG_CANNOT_END_STMT;
  table[syntaxKind.CommaToken] |= FLAG_CANNOT_END_STMT | FLAG_CANNOT_START_STMT;
  table[syntaxKind.ColonToken] |= FLAG_CANNOT_END_STMT | FLAG_CANNOT_START_STMT;
  table[syntaxKind.EqualsToken] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.EqualsGreaterThanToken] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.BarToken] |= FLAG_CANNOT_END_STMT | FLAG_CANNOT_START_STMT;
  table[syntaxKind.AmpersandToken] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;
  table[syntaxKind.DotToken] |= FLAG_CANNOT_END_STMT | FLAG_CANNOT_START_STMT;
  table[syntaxKind.DotDotDotToken] |= FLAG_CANNOT_END_STMT;
  table[syntaxKind.LessThanToken] |= FLAG_CANNOT_END_STMT;
  table[syntaxKind.TemplateHead] |= FLAG_CANNOT_END_STMT;
  table[syntaxKind.TemplateMiddle] |= FLAG_CANNOT_END_STMT |
    FLAG_CANNOT_START_STMT;

  table[syntaxKind.CloseBraceToken] |= FLAG_CANNOT_START_STMT;
  table[syntaxKind.CloseParenToken] |= FLAG_CANNOT_START_STMT;
  table[syntaxKind.CloseBracketToken] |= FLAG_CANNOT_START_STMT;
  table[syntaxKind.QuestionToken] |= FLAG_CANNOT_START_STMT;
  table[syntaxKind.TemplateTail] |= FLAG_CANNOT_START_STMT;

  return table;
}

function containsLineBreak(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const charCode = text.charCodeAt(i);
    if (
      charCode === newLineCharCode ||
      charCode === carriageReturnCharCode ||
      charCode === lineSeparatorCharCode ||
      charCode === paragraphSeparatorCharCode
    ) {
      return true;
    }
  }
  return false;
}
