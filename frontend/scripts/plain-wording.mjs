/**
 * One-off, repeatable codemod: turns "[ CAPITALS ]" interface wording into
 * plain sentence case. Only text shown to users changes; codes, API values
 * and comparisons do not. Safe to run again after merging a branch that still
 * uses the old wording:
 *
 *   node scripts/plain-wording.mjs [--check] [file ...]
 *
 * --check changes nothing and exits 1 when old wording is left.
 */
import fs from "node:fs";
import ts from "typescript";

import { isCapitals, plainCase } from "../src/lib/plain-case.ts";

const args = process.argv.slice(2);
const check = args.includes("--check");
const report = args.includes("--report");
const named = args.filter((arg) => !arg.startsWith("--"));
const files = named.length
  ? named
  : fs
      .readdirSync("src", { recursive: true })
      .map((file) => `src/${file}`.replaceAll("\\", "/"))
      .filter(
        (file) =>
          /\.tsx?$/.test(file) &&
          !/routeTree\.gen|schema\.d|lib\/(wording|plain-case|sample-data)\.ts/.test(file),
      );

const K = ts.SyntaxKind;
const CODE_ATTRIBUTES =
  /^(value|side|default[A-Z].*|initial[A-Z].*|className|id|type|name|kind|status|tone|mode|role|to|key|variant|size|method|form|htmlFor|autoComplete|inputMode|pattern|accept|format|entityType|recordType|documentType|sourceType|testId|data-.*|d|viewBox|step|rel|target)$/;
const TEXT_PROPERTIES =
  /^(header|label|meta|message|description|detail|title|hint|placeholder|note|emptyTitle|emptyMessage|confirmLabel|workingLabel|busyLabel|pickerTitle|searchPlaceholder|subtitle|eyebrow|unit|actionLabel|summary|caption|allLabel|error|fallback|grain|heading|help|text|required_error|successMessage|.*(Label|Title|Message|Hint|Text|Placeholder))$/;
const TEXT_NAMES = /label|title|text|message|hint|heading|describe|meta|summary|caption|wording|note|reason|display|copy/i;
const TEXT_CALLS =
  /(message|error|toast|issue|alert|kpi|optionalText|optionalDecimal|quantityField|rateDecimal|positiveInteger|discountPctField|positiveDecimalField|required\w*|\.(min|max|regex|refine|length|email|nonempty|superRefine|push)|label|text|title|setNotice\w*)$/i;

const looksLikeText = (text) => /[A-Z…] [A-Z(—·]|\[ | \]|\.$|\.\.\./.test(text);
const skipped = [];

function nameOf(node) {
  return node?.name && "text" in node.name ? node.name.text : "";
}

/** Where a literal ends up: "text", "code" or "unknown", and whether it starts a sentence. */
function destination(node) {
  let child = node;
  let start = true;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    switch (parent.kind) {
      case K.ParenthesizedExpression:
      case K.AsExpression:
      case K.SatisfiesExpression:
      case K.NonNullExpression:
        continue;
      case K.ConditionalExpression:
        if (child === parent.condition) return { kind: "code" };
        continue;
      case K.BinaryExpression: {
        const operator = parent.operatorToken.kind;
        if (operator === K.PlusToken) {
          if (child === parent.right) start = false;
          continue;
        }
        if (operator === K.BarBarToken || operator === K.QuestionQuestionToken) continue;
        if (operator === K.AmpersandAmpersandToken && child === parent.right) continue;
        if (operator === K.EqualsToken && /title|textContent/.test(parent.left.getText())) {
          return { kind: "text", start };
        }
        return { kind: "code" };
      }
      case K.TemplateSpan: {
        const template = parent.parent;
        if (template.templateSpans[0] !== parent || template.head.text.trim()) start = false;
        child = parent;
        parent = template;
        continue;
      }
      case K.JsxExpression: {
        const owner = parent.parent;
        if (ts.isJsxAttribute(owner)) {
          return { kind: CODE_ATTRIBUTES.test(owner.name.getText()) ? "code" : "text", start };
        }
        return { kind: "text", start: start && startsLine(parent) };
      }
      case K.JsxAttribute:
        return { kind: CODE_ATTRIBUTES.test(parent.name.getText()) ? "code" : "text", start };
      case K.PropertyAssignment: {
        if (child === parent.name) return { kind: "code" };
        const property = parent.name.getText().replace(/["']/g, "");
        if (TEXT_PROPERTIES.test(property)) return { kind: "text", start };
        // Checklist entries: { label, ok, value: "SET" } show the value as text.
        if (property === "value" && parent.parent.properties?.some((item) => item.name?.getText() === "ok")) {
          return { kind: "text", start };
        }
        for (let up = parent.parent; up; up = up.parent) {
          if (ts.isVariableDeclaration(up)) {
            if (/LABEL|TITLE|TEXT|MESSAGE|HINT|NOTE|DESCRIPTION|HEADING|NAMES|COPY/i.test(up.name.getText())) {
              return { kind: "text", start };
            }
            break;
          }
          if (ts.isFunctionLike(up)) break;
        }
        return { kind: "unknown", start };
      }
      case K.BindingElement:
      case K.Parameter:
      case K.VariableDeclaration: {
        const name = parent.name.getText();
        return { kind: TEXT_NAMES.test(name) || TEXT_PROPERTIES.test(name) ? "text" : "unknown", start };
      }
      case K.CallExpression:
      case K.NewExpression: {
        if (child === parent.expression) return { kind: "code" };
        const callee = parent.expression.getText().replace(/\s+/g, "");
        if (/Error$|toast$/i.test(callee) || TEXT_CALLS.test(callee)) return { kind: "text", start };
        return { kind: "unknown", start };
      }
      case K.ReturnStatement:
      case K.ArrowFunction: {
        if (ts.isReturnStatement(parent)) {
          let owner = parent.parent;
          while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
          const name = nameOf(owner) || nameOf(owner?.parent) || (owner?.parent && ts.isCallExpression(owner.parent) ? nameOf(owner.parent.parent) : "");
          return { kind: TEXT_NAMES.test(name) ? "text" : "unknown", start };
        }
        if (child !== parent.body) return { kind: "code" };
        const name = nameOf(parent.parent) || (ts.isPropertyAssignment(parent.parent) ? parent.parent.name.getText() : "");
        if (name === "render") return { kind: "text", start };
        return { kind: TEXT_NAMES.test(name) || TEXT_PROPERTIES.test(name) ? "text" : "unknown", start };
      }
      case K.CaseClause:
      case K.LiteralType:
      case K.ImportDeclaration:
      case K.ElementAccessExpression:
        return { kind: "code" };
      default:
        return { kind: "unknown", start };
    }
  }
  return { kind: "unknown", start };
}

/** True when nothing readable comes before this JSX child on the same line of text. */
function startsLine(node) {
  const siblings = node.parent.children;
  if (!siblings) return true;
  for (let index = siblings.indexOf(node) - 1; index >= 0; index -= 1) {
    const before = siblings[index];
    if (ts.isJsxText(before)) {
      const text = before.text.replace(/[[\]!]/g, "").trim();
      if (!text) continue;
      return /[.·:]$/.test(text);
    }
    if (ts.isJsxSelfClosingElement(before)) continue;
    if (ts.isJsxElement(before)) return !/^(strong|b|code|em)$/.test(before.openingElement.tagName.getText());
    return false;
  }
  return true;
}

/** Remove the bracket and marker ornaments; keep the words. */
function plainMarks(text) {
  return text
    .replace(/\[!\]\s*/g, "")
    .replace(/\[ X \]/g, "×")
    .replace(/\[ \.\.\. \]/g, "Browse")
    .replace(/&lt; PREV\b|< PREV\b/g, "PREVIOUS")
    .replace(/ (?:&gt;|>)(?= \])/g, "")
    .replace(/\[ (?=\S)/g, "")
    .replace(/(\S) \]/g, "$1")
    .replace(/^(\s*)\[ $/g, "$1")
    .replace(/^ \](?=\s|$|[.,·])/g, "")
    .replace(/ ?\.\.\.$/g, "…")
    .replace(/ ?\.\.\.(?=\s|$)/g, "…");
}

function convert(raw, start) {
  const marked = plainMarks(raw);
  return (isCapitals(raw) && !raw.startsWith("e.g. ")) ? plainCase(marked, start) : marked;
}

let changedFiles = 0;
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits = [];
  const replace = (from, to, text) => {
    if (source.slice(from, to) !== text) edits.push([from, to, text]);
  };

  const visit = (node) => {
    if (ts.isJsxText(node)) {
      const raw = source.slice(node.pos, node.end);
      if (raw.trim()) {
        let text = raw;
        const lines = raw.trim();
        // "[ {count} ]": the brackets sit in the text either side of the value.
        if (/^\s*\[\s*$/.test(raw)) text = raw.replace(/\[ ?/, "");
        else if (/^\s*\]\s*$/.test(raw)) text = raw.replace(/ ?\]/, "");
        else {
          text = raw.replace(/ \[ $/, " ").replace(/^ \]/, "");
          text = convert(text, startsLine(node));
        }
        if (lines) replace(node.pos, node.end, text);
      }
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      [K.TemplateHead, K.TemplateMiddle, K.TemplateTail].includes(node.kind)
    ) {
      const isHead = node.kind === K.TemplateHead;
      const isPart = node.kind === K.TemplateMiddle || node.kind === K.TemplateTail;
      const open = 1;
      const close = isHead || node.kind === K.TemplateMiddle ? 2 : 1;
      const from = node.getStart(tree) + open;
      const to = node.end - close;
      const raw = source.slice(from, to);
      if ((isCapitals(raw) && !raw.startsWith("e.g. ")) || /\[ | \]|\[$|^\]|\[!\]/.test(raw)) {
        const anchor = isHead ? node.parent : isPart ? node.parent.parent : node;
        const place = ts.isTemplateExpression(anchor) || !isPart ? destination(anchor) : { kind: "unknown" };
        const isText = place.kind === "text" || (place.kind === "unknown" && looksLikeText(raw));
        if (isText) {
          let text = raw;
          if (isHead || isPart) text = text.replace(/\[ $/, "").replace(/^ \]/, "");
          replace(from, to, convert(text, place.start && !isPart));
        } else if (place.kind === "unknown") {
          skipped.push(`${file}:${tree.getLineAndCharacterOfPosition(from).line + 1} ${raw}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  if (edits.length) {
    changedFiles += 1;
    if (check) {
      const { line } = tree.getLineAndCharacterOfPosition(edits[0][0]);
      console.log(`${file}:${line + 1} ${source.slice(edits[0][0], edits[0][1]).trim()}`);
    } else {
      let next = source;
      for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0])) {
        next = next.slice(0, from) + text + next.slice(to);
      }
      fs.writeFileSync(file, next);
    }
  }
}

if (report) skipped.forEach((entry) => console.log(`left alone: ${entry}`));
console.log(`${changedFiles} file(s) ${check ? "still use the old wording" : "changed"}.`);
if (check && changedFiles) process.exit(1);
