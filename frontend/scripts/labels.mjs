/**
 * Custom labels tool (feature 38, stage 2).
 *
 *   node scripts/labels.mjs            rebuild the label catalogue from the code
 *   node scripts/labels.mjs --check    exit 1 when the catalogue is out of date, a
 *                                      key has two meanings, or text is typed
 *                                      straight into a screen
 *   node scripts/labels.mjs --wrap [file ...]
 *                                      move text typed into screens into labels;
 *                                      safe to run again after merging a branch
 *   node scripts/labels.mjs --unsure   list text the tool left alone
 *
 * English stays beside the code that shows it: t("key", "English"). The
 * catalogue lists every key for the server, the Labels screen and translators.
 * --wrap and --check cover every screen, or the files named.
 * Beside the catalogue, screens.json lists the labels of every screen, so that the
 * Labels screen can show one screen at a time.
 * To leave a piece of text alone, put a "not a label" comment on its line or
 * the line above.
 */
import fs from "node:fs";
import ts from "typescript";

import { isCapitals, plainCase } from "../src/lib/plain-case.ts";

const CATALOGUE = "../backend/app/domains/labels/catalogue.json";
const SCREENS = "../backend/app/domains/labels/screens.json";
const args = process.argv.slice(2);
const wrap = args.includes("--wrap");
const check = args.includes("--check");
const unsure = args.includes("--unsure");
const named = args.filter((arg) => !arg.startsWith("--"));

/** Generated files, sample data, and printed documents, which keep their own wording. */
const SKIP = /routeTree\.gen|schema\.d|lib\/(wording|plain-case|labels)\.ts|document-renderer|lib\/sample-data|vite-env|src\/main\.tsx/;

const config = ts.getParsedCommandLineOfConfigFile("tsconfig.json", {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (problem) => {
    throw new Error(String(problem.messageText));
  },
});
const program = ts.createProgram(config.fileNames, config.options);
const checker = program.getTypeChecker();
const sources = program
  .getSourceFiles()
  .filter((file) => /\/src\/.*\.tsx?$/.test(file.fileName) && !/node_modules/.test(file.fileName) && !SKIP.test(file.fileName));
const shortName = (file) => file.fileName.slice(file.fileName.indexOf("/src/") + 1);

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const CODE_ATTRIBUTES =
  /^(value|side|default[A-Z].*|initial[A-Z].*|\w*[cC]lassName|id|type|name|kind|status|tone|mode|role|to|from|href|src|key|variant|size|method|form|htmlFor|autoComplete|inputMode|pattern|accept|format|entityType|recordType|documentType|sourceType|testId|data-.*|d|viewBox|step|rel|target|style|permission|aria-(labelledby|describedby|controls|live|current|haspopup|sort|owns|activedescendant))$/;
const TEXT_ATTRIBUTES = /^(aria-label|aria-description|aria-roledescription|aria-valuetext|alt)$/;
const TEXT_PROPERTIES =
  /^(header|label|meta|message|description|detail|title|hint|placeholder|note|emptyTitle|emptyMessage|confirmLabel|workingLabel|busyLabel|pickerTitle|searchPlaceholder|subtitle|eyebrow|unit|actionLabel|summary|caption|allLabel|error|fallback|grain|heading|help|text|required_error|successMessage|.*(Label|Title|Message|Hint|Text|Summary|Placeholder))$/;
const TEXT_NAMES = /label|title|text|message|hint|heading|describe|meta|summary|caption|wording|note|reason|display|copy|notice|warning|problem|error|issue/i;
const TEXT_MAPS = /LABEL|TITLE|TEXT|MESSAGE|HINT|NOTE|DESCRIPTION|HEADING|NAMES|COPY/i;
const TEXT_CALLS =
  /(message|error|toast|issue|alert|kpi|optionalText|optionalDecimal|quantityField|rateDecimal|positiveInteger|discountPctField|positiveDecimalField|required\w*|\.(min|max|regex|refine|length|email|nonempty|superRefine)|label|text|title|setNotice\w*)$/i;
const CODE_CALLS =
  /(^|\.)(t|tn|tx|includes|has|get|set|startsWith|endsWith|split|join|replace|replaceAll|querySelector|getElementById|addEventListener|removeEventListener|createElement|setAttribute|getAttribute|useWatch|watch|register|setValue|getValues|trigger|cn|cva|clsx|sentenceCase|can|hasPermission|fetch|request|append|encodeURIComponent|createFileRoute|matchMedia|assertNever|indexOf|localeCompare|padStart|padEnd|literal|enum|setFocus|clearErrors|invalidate\w*)$/;

const nameOf = (node) => (node?.name && "text" in node.name ? node.name.text : "");
const hasWords = (text) => /\p{L}{2}/u.test(text.replace(/\{\w+\}/g, ""));
const looksLikeText = (text) =>
  /^[\s("“]*(\p{Lu}[\p{Ll}’']+|A|I|No|[A-Z]{2,5}) [\p{L}\d(“{—·&-]/u.test(text) || /\p{Ll}[ ,;:]+\p{Ll}.*[.?!…]$/u.test(text);

/** Where a piece of text ends up: "text", "code" or "unknown". */
function destination(node) {
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    switch (parent.kind) {
      case K.ParenthesizedExpression:
      case K.AsExpression:
      case K.SatisfiesExpression:
      case K.NonNullExpression:
      case K.ArrayLiteralExpression:
      case K.TemplateSpan:
      case K.TemplateExpression:
        continue;
      case K.ConditionalExpression:
        if (child === parent.condition) return "code";
        continue;
      case K.BinaryExpression: {
        const operator = parent.operatorToken.kind;
        if (operator === K.PlusToken || operator === K.BarBarToken || operator === K.QuestionQuestionToken) continue;
        if (operator === K.AmpersandAmpersandToken && child === parent.right) continue;
        if (operator === K.EqualsToken && child === parent.right) {
          const left = parent.left.getText();
          if (/\.displayName$/.test(left)) return "code";
          if (/(title|textContent)$/.test(left) || TEXT_NAMES.test(left)) return "text";
          return "unknown";
        }
        return "code";
      }
      case K.JsxExpression:
        if (ts.isJsxAttribute(parent.parent)) return attribute(parent.parent);
        return "text";
      case K.JsxAttribute:
        return attribute(parent);
      case K.PropertyAssignment: {
        if (child === parent.name) return "code";
        const property = parent.name.getText().replace(/["']/g, "");
        if (TEXT_PROPERTIES.test(property) || TEXT_ATTRIBUTES.test(property)) return "text";
        if (CODE_ATTRIBUTES.test(property) && !(property === "value" && parent.parent.properties?.some((item) => item.name?.getText() === "ok"))) {
          if (property !== "value" && property !== "name") return "code";
        }
        if (property === "value" && parent.parent.properties?.some((item) => item.name?.getText() === "ok")) return "text";
        for (let up = parent.parent; up; up = up.parent) {
          if (ts.isVariableDeclaration(up)) {
            if (TEXT_MAPS.test(up.name.getText())) return "text";
            break;
          }
          if (ts.isFunctionLike(up)) break;
        }
        return "unknown";
      }
      case K.BindingElement:
      case K.Parameter:
      case K.VariableDeclaration: {
        const name = parent.name.getText();
        return TEXT_NAMES.test(name) || TEXT_PROPERTIES.test(name) ? "text" : "unknown";
      }
      case K.CallExpression:
      case K.NewExpression: {
        if (child === parent.expression) return "code";
        const callee = parent.expression.getText().replace(/\s+/g, "");
        if (CODE_CALLS.test(callee)) return "code";
        if (/Error$|toast$/i.test(callee) || TEXT_CALLS.test(callee)) return "text";
        return "unknown";
      }
      case K.ReturnStatement:
      case K.ArrowFunction: {
        if (ts.isReturnStatement(parent)) {
          let owner = parent.parent;
          while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
          const name =
            nameOf(owner) ||
            nameOf(owner?.parent) ||
            (owner?.parent && ts.isCallExpression(owner.parent) ? nameOf(owner.parent.parent) : "");
          return TEXT_NAMES.test(name) ? "text" : "unknown";
        }
        if (child !== parent.body) return "code";
        const name = nameOf(parent.parent) || (ts.isPropertyAssignment(parent.parent) ? parent.parent.name.getText() : "");
        if (name === "render") return "text";
        return TEXT_NAMES.test(name) || TEXT_PROPERTIES.test(name) ? "text" : "unknown";
      }
      case K.CaseClause:
      case K.LiteralType:
      case K.ImportDeclaration:
      case K.ExportDeclaration:
      case K.ElementAccessExpression:
      case K.ComputedPropertyName:
      case K.TaggedTemplateExpression:
      case K.EnumMember:
        return "code";
      default:
        return "unknown";
    }
  }
  return "unknown";
}

function attribute(node) {
  const name = node.name.getText();
  if (CODE_ATTRIBUTES.test(name)) return "code";
  return TEXT_ATTRIBUTES.test(name) || TEXT_PROPERTIES.test(name) ? "text" : "unknown";
}

/** A literal whose type allows only fixed values ("OPEN" | "CLOSED") is a code. */
function isFixedValue(node) {
  if (ts.isTemplateExpression(node)) return false;
  const type = checker.getContextualType(node);
  if (!type) return false;
  const parts = type.isUnion() ? type.types : [type];
  return parts.some((part) => part.flags & F.StringLiteral) && !parts.some((part) => part.flags & F.String);
}

function markedNotALabel(node, file) {
  const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
  const starts = file.getLineStarts();
  const text = file.text.slice(starts[Math.max(0, line - 1)], starts[line + 1] ?? file.text.length);
  return /not a label/.test(text);
}

const isLabelCall = (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(t|tn|tx)$/.test(node.expression.text);

// --- Text as it reads on screen ---------------------------------------------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", mdash: "—", ndash: "–", hellip: "…", middot: "·", times: "×", rarr: "→", larr: "←", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", pound: "£", check: "✓", bull: "•" };
const decode = (text) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (!(name in ENTITIES)) throw new Error(`Unknown entity ${all}`);
    return ENTITIES[name];
  });

/** The JSX rule: line breaks and the spaces around them vanish between lines. */
function jsxText(raw) {
  const lines = raw.split(/\r?\n/);
  if (lines.length === 1) return decode(raw);
  const kept = lines
    .map((line, index) => {
      let text = line.replace(/\t/g, " ");
      if (index > 0) text = text.replace(/^ +/, "");
      if (index < lines.length - 1) text = text.replace(/ +$/, "");
      return text;
    })
    .filter((line) => line);
  return decode(kept.join(" "));
}

const INLINE_TAGS = new Set(["strong", "b", "em", "code", "kbd", "a", "Link", "abbr"]);

/** string and number values can be placed inside a label; null shows as nothing. */
function isPlainValue(expression) {
  const type = checker.getTypeAtLocation(expression);
  const parts = type.isUnion() ? type.types : [type];
  const plain = F.StringLike | F.NumberLike | F.Null | F.Undefined;
  return parts.every((part) => part.flags & plain) && parts.some((part) => part.flags & (F.StringLike | F.NumberLike));
}

function valueName(expression) {
  let found = "";
  const visit = (node) => {
    if (found) return;
    if (ts.isIdentifier(node)) found = node.text;
    else if (ts.isPropertyAccessExpression(node)) {
      const owner = node.expression.getText();
      found = node.name.text === "length" && ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.name.text === "length" ? owner : node.name.text;
      if (/^(length|name|code|data|value|id)$/.test(found) && /^\w+$/.test(owner)) found = owner;
      if (!/^\w+$/.test(found)) found = "value";
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(to\w+|trim|join|slice|toFixed)$/.test(node.expression.name.text)) {
      visit(node.expression.expression);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      node.arguments?.forEach(visit);
      if (!found && ts.isIdentifier(node.expression)) found = node.expression.text;
    } else if (ts.isConditionalExpression(node)) {
      visit(node.whenTrue);
      visit(node.whenFalse);
    } else if (ts.isJsxAttributes(node) || ts.isStringLiteralLike(node)) return;
    else if (ts.isJsxElement(node)) node.children.forEach(visit);
    else ts.forEachChild(node, visit);
  };
  visit(expression);
  if (/^[A-Z0-9_]+$/.test(found)) found = found.toLowerCase();
  if (found && !/^(t|tn|tx|undefined|null|value|data|\w*[iI]d)$/.test(found)) return found.replace(/_(\w)/g, (_, letter) => letter.toUpperCase());
  return /\blength\b/.test(expression.getText()) || checker.getTypeAtLocation(expression).flags & F.NumberLike ? "count" : "value";
}

/** Splits "x === 1 ? 'line' : 'lines'" style choices out of a sentence. */
function choice(expression) {
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isConditionalExpression(node)) return null;
  const literal = (side) => (ts.isStringLiteralLike(side) ? side.text : null);
  const yes = literal(node.whenTrue);
  const no = literal(node.whenFalse);
  if (yes === null || no === null) return null;
  const condition = node.condition;
  if (ts.isBinaryExpression(condition) && condition.right.getText() === "1") {
    if (condition.operatorToken.kind === K.EqualsEqualsEqualsToken) return { count: condition.left, one: yes, other: no, yes, no, condition };
    if (condition.operatorToken.kind === K.ExclamationEqualsEqualsToken) return { count: condition.left, one: no, other: yes, yes, no, condition };
  }
  return { count: null, yes, no, condition };
}

// --- Keys --------------------------------------------------------------------

const catalogue = fs.existsSync(CATALOGUE) ? JSON.parse(fs.readFileSync(CATALOGUE, "utf8")).labels : [];
const byKey = new Map();
const problems = [];
const register = (key, english, where, kind) => {
  const known = byKey.get(key);
  if (!known) byKey.set(key, { english, where: new Set([where]), kinds: new Set([kind]) });
  else {
    if (known.english !== english) problems.push(`${where}: "${key}" is "${known.english}" elsewhere and "${english}" here`);
    known.where.add(where);
    known.kinds.add(kind);
  }
};

function areaOf(file) {
  const path = shortName(file);
  const feature = path.match(/^src\/features\/([^/]+)\//);
  if (feature) return feature[1];
  if (path.startsWith("src/components/")) return path.split("/")[2] === "ui" ? "common" : "layout";
  const route = path.match(/^src\/routes\/(?:_app\/)?([\w-]+)/);
  if (route) return `page-${route[1].replace(/^_+/, "")}`;
  return "common";
}

function slug(english) {
  const words = english
    .replace(/\{(\w+)\}/g, " $1 ")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase());
  return words.slice(0, 7).join("-").slice(0, 60).replace(/-+$/, "") || "text";
}

/** Text used in this many areas shares one "common" label. */
const SHARED_AREAS = 3;
/** Short words that need a different translation as a button than as a heading. */
const areasByText = new Map();
const newKeys = new Map();

function kindOf(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (ts.isJsxAttribute(up)) {
      const name = up.name.getText();
      if (name === "title") return ts.isIdentifier(up.parent.parent.tagName) && /^[a-z]/.test(up.parent.parent.tagName.text) ? "tooltip" : "heading";
      if (name === "aria-label" || name === "alt") return "tooltip";
      if (/placeholder|hint/i.test(name)) return "hint";
      if (/confirm|working|busy|action/i.test(name)) return "button";
      return "text";
    }
    if (ts.isPropertyAssignment(up)) {
      const name = up.name.getText();
      if (name === "header") return "column";
      if (/placeholder|hint/i.test(name)) return "hint";
      return "text";
    }
    if (ts.isJsxElement(up)) {
      const tag = up.openingElement.tagName.getText();
      if (/^(button|Button|IconButton)$/.test(tag)) return "button";
      if (/^(h[1-6]|legend)$/.test(tag)) return "heading";
      if (tag === "th") return "column";
      if (/^(label|dt)$/.test(tag)) return "field";
      return "text";
    }
    if (ts.isCallExpression(up) || ts.isNewExpression(up)) return "message";
    if (ts.isFunctionLike(up)) return "text";
  }
  return "text";
}

const isAction = (english, kind) => kind === "button" && !/ /.test(english);

function keyFor(english, file, kind) {
  const action = isAction(english, kind);
  const id = `${action ? "action" : ""}|${english}`;
  const area = areaOf(file);
  const shared = (areasByText.get(id)?.size ?? 0) >= SHARED_AREAS;
  const prefix = shared ? "common" : area;
  const base = `${prefix}.${action ? "action-" : ""}${slug(english)}`;
  const memo = `${prefix}|${id}`;
  if (newKeys.has(memo)) return newKeys.get(memo);
  let key = base;
  for (let number = 2; byKey.has(key) || byKey.has(`${key}.one`); number += 1) {
    if (byKey.get(key)?.english === english) break;
    key = `${base}-${number}`;
  }
  newKeys.set(memo, key);
  return key;
}

// --- Reading labels already in the code ---------------------------------------

function collect(file) {
  const where = shortName(file);
  const visit = (node) => {
    if (isLabelCall(node)) {
      const name = node.expression.text;
      const [key, second, third] = node.arguments;
      const place = `${where}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (!key || !ts.isStringLiteralLike(key)) {
        problems.push(`${place}: a label key must be fixed text`);
      } else if (name === "tn") {
        const forms = third && ts.isObjectLiteralExpression(third) ? Object.fromEntries(third.properties.map((item) => [item.name.getText(), item.initializer])) : {};
        if (forms.one && forms.other && ts.isStringLiteralLike(forms.one) && ts.isStringLiteralLike(forms.other)) {
          register(`${key.text}.one`, forms.one.text, where, kindOf(node));
          register(`${key.text}.other`, forms.other.text, where, kindOf(node));
        } else problems.push(`${place}: tn needs { one, other } as fixed text`);
      } else if (second && ts.isStringLiteralLike(second)) register(key.text, second.text, where, kindOf(node));
      else problems.push(`${place}: the English text must be fixed text`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

// --- Which screens show a label --------------------------------------------------

/** Parts of the page around every screen, and controls used on all of them. */
const SHARED_FILE = /^src\/(components|lib)\//;
const statementLabels = new Map();
const statementUses = new Map();

/** The statement at the top of a file that holds this piece of code. */
function topStatement(node) {
  let top = node;
  while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
  return top.parent ? top : null;
}

const isScreenSource = new Set(sources);

/** The labels a top-level statement shows itself, and the statements it uses. */
function readStatement(statement) {
  const labels = new Set();
  const uses = new Set();
  const addSymbol = (symbol) => {
    const found = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    for (const declaration of found?.declarations ?? []) {
      if (!isScreenSource.has(declaration.getSourceFile())) continue;
      const top = topStatement(declaration);
      // A route that asks its parent route for the session does not show it.
      if (top && top !== statement && (!isRoute(shortName(top.getSourceFile())) || top.getSourceFile() === statement.getSourceFile())) uses.add(top);
    }
  };
  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    if (isLabelCall(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      const key = node.arguments[0].text;
      if (node.expression.text === "tn") labels.add(`${key}.one`).add(`${key}.other`);
      else labels.add(key);
    }
    if (ts.isCallExpression(node) && node.expression.kind === K.ImportKeyword) {
      // A screen or panel that loads later, such as the document designer.
      const module = checker.getSymbolAtLocation(node.arguments[0]);
      if (module) checker.getExportsOfModule(module).forEach(addSymbol);
    }
    if (ts.isShorthandPropertyAssignment(node)) addSymbol(checker.getShorthandAssignmentValueSymbol(node));
    else if (ts.isIdentifier(node)) addSymbol(checker.getSymbolAtLocation(node));
    ts.forEachChild(node, visit);
  };
  visit(statement);
  statementLabels.set(statement, labels);
  statementUses.set(statement, uses);
}

function usesOf(statement) {
  if (!statementUses.has(statement)) readStatement(statement);
  return statementUses.get(statement);
}

/** Every statement that can be reached from these, themselves included. */
function reachedFrom(statements) {
  const seen = new Set(statements);
  for (const statement of seen) for (const next of usesOf(statement)) seen.add(next);
  return seen;
}

const isRoute = (name) => name.startsWith("src/routes/");
const isFeatureFile = (name) => /^src\/features\/.*\.tsx$/.test(name);

/** Names that a file or folder name cannot give. */
const SCREEN_NAMES = { "src/routes/__root.tsx": "Error pages", "src/routes/_app.tsx": "Menu and top bar", "src/routes/_app/denied.tsx": "Access denied" };
const SCREEN_WORDS = { vat: "VAT", mfa: "MFA", ar: "AR", pos: "PO", uom: "unit of measure" };

function screenTitle(name, area, isGeneral) {
  if (name in SCREEN_NAMES) return SCREEN_NAMES[name];
  const file = name.replace(/^.*\//, "").replace(/\.\w+$/, "").replace(/-page$/, "");
  const words = (isGeneral ? `${area}-${file}` : file).split(/[-.$_]+/).filter(Boolean).map((word) => SCREEN_WORDS[word] ?? word).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Screens are the pages that routes show. Adding and editing a record usually
 * share one. The labels of each screen are in three groups: "page" for the page
 * itself, "panels" for the parts it is built from, and "shared" for common
 * labels and the controls used on every screen.
 */
function collectScreens() {
  const starts = new Map();
  for (const file of sources) {
    const route = shortName(file);
    if (!isRoute(route)) continue;
    const own = file.statements.filter((statement) => !ts.isImportDeclaration(statement));
    const parts = [...new Set(own.flatMap((statement) => [...usesOf(statement)]))].filter((part) => isFeatureFile(shortName(part.getSourceFile())));
    const pages = parts.filter((part) => /-page\.tsx$/.test(shortName(part.getSourceFile())));
    const shown = pages.length ? pages : parts;
    const files = new Set(shown.map((part) => part.getSourceFile()));
    const add = (name, area, statements, itself) => {
      if (!starts.has(name)) starts.set(name, { area, statements: new Set(), itself: new Set() });
      const screen = starts.get(name);
      statements.forEach((statement) => screen.statements.add(statement));
      itself.forEach((item) => screen.itself.add(item));
    };
    // A route made of several sections, such as Settings, is one screen.
    if (!files.size || (files.size > 1 && !pages.length)) {
      add(route, areaOf(file), own, [route, ...[...files].map(shortName)]);
      continue;
    }
    const withText = own.filter((statement) => statementLabels.get(statement).size);
    for (const page of files) {
      const statements = shown.filter((part) => part.getSourceFile() === page);
      add(shortName(page), areaOf(page), [...statements, ...withText], [shortName(page), route]);
    }
  }
  const found = [];
  for (const [name, { area, statements, itself }] of starts) {
    const groups = { page: new Set(), panels: new Set(), shared: new Set() };
    for (const statement of reachedFrom(statements)) {
      const from = shortName(statement.getSourceFile());
      for (const key of statementLabels.get(statement)) {
        if (key.startsWith("common.") || (SHARED_FILE.test(from) && !isRoute(name))) groups.shared.add(key);
        else (itself.has(from) || (name === "src/routes/_app.tsx" && from.startsWith("src/components/layout/")) ? groups.page : groups.panels).add(key);
      }
    }
    for (const key of groups.page) for (const other of [groups.panels, groups.shared]) other.delete(key);
    for (const key of groups.panels) groups.shared.delete(key);
    // Routes that only hold other routes show nothing themselves.
    if (groups.page.size + groups.panels.size) found.push({ name, area, groups });
  }
  const names = found.map(({ name, area }) => screenTitle(name, area));
  const isGeneral = (title) => title === "Form" || title === "List" || names.indexOf(title) !== names.lastIndexOf(title);
  return found
    .map(({ name, area, groups }, index) => ({
      id: name.replace(/^src\/(features|routes)\//, "").replace(/\.\w+$/, ""),
      name: screenTitle(name, area, isGeneral(names[index])),
      area,
      ...Object.fromEntries(Object.entries(groups).map(([group, keys]) => [group, [...keys].sort()])),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

// --- Finding and replacing text typed into screens ------------------------------

const found = [];
const doubtful = [];
let counting = false;

function transformFile(file) {
  const source = file.text;
  const place = (node) => `${shortName(file)}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
  let used = new Set();

  /** The source of a node with every label inside it replaced. */
  const print = (node) => {
    const special = replaceNode(node);
    if (special !== null) return special;
    let out = "";
    let at = node.getStart(file);
    if (ts.isJsxText(node)) return source.slice(node.pos, node.end);
    const children = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    children.sort((a, b) => a.pos - b.pos);
    for (const child of children) {
      const from = ts.isJsxText(child) ? child.pos : child.getStart(file);
      if (from < at) continue;
      out += source.slice(at, from) + print(child);
      at = child.end;
    }
    return out + source.slice(at, node.end);
  };

  const call = (parts, node, jsx) => {
    // parts: string | { expression, rich }
    const kind = kindOf(node);
    const choices = parts.filter((part) => typeof part !== "string" && !part.rich).map((part) => [part, choice(part.expression)]).filter(([, found]) => found);
    const conditions = new Set(choices.map(([, found]) => found.condition.getText()));
    const build = (pick) => {
      const values = new Map();
      let english = "";
      for (const part of parts) {
        if (typeof part === "string") {
          english += part;
          continue;
        }
        const chosen = choices.find(([item]) => item === part);
        if (chosen && pick) {
          english += chosen[1][pick];
          continue;
        }
        const text = part.expression.getText();
        const existing = [...values].find(([, value]) => value.text === text);
        let name = existing?.[0];
        if (!name) {
          const base = valueName(part.expression);
          name = base;
          for (let number = 2; values.has(name); number += 1) name = `${base}${number}`;
          values.set(name, { text, part });
        }
        english += `{${name}}`;
      }
      return { english: english.trim(), values };
    };
    const emit = (name, english, values, extra) => {
      const id = `${isAction(english, kind) ? "action" : ""}|${english}`;
      if (counting) {
        if (!areasByText.has(id)) areasByText.set(id, new Set());
        areasByText.get(id).add(areaOf(file));
      }
      const key = keyFor(english, file, kind);
      if (!counting && name !== "tn") register(key, english, shortName(file), kind);
      const list = [...values].map(([label, value]) => {
        const code = print(value.part.expression);
        return code === label ? label : `${label}: ${code}`;
      });
      used.add(name);
      const tail = list.length ? `, { ${list.join(", ")} }` : "";
      const head = extra ? extra(key) : `${name}(${JSON.stringify(key)}, ${JSON.stringify(english)}`;
      const line = `${head}${tail})`;
      if (line.length <= 96 || line.includes("\n")) return line;
      const column = source.slice(source.lastIndexOf("\n", node.getStart(file)) + 1).match(/^\s*/)[0];
      const pad = `${column}  `;
      if (extra) return line;
      return `${name}(\n${pad}${JSON.stringify(key)},\n${pad}${JSON.stringify(english)}${list.length ? `,\n${pad}{ ${list.join(", ")} }` : ""},\n${column})`;
    };
    const rich = parts.some((part) => typeof part !== "string" && part.rich);
    const name = rich ? "tx" : "t";
    found.push(`${place(node)} ${build(null).english}`);
    if (choices.length && conditions.size === 1) {
      const first = choices[0][1];
      if (first.count && !rich) {
        const one = build("one");
        const other = build("other");
        const count = first.count.getText();
        for (const [label, value] of other.values) if (value.text === count) {
          one.english = one.english.replaceAll(`{${label}}`, "{count}");
          other.english = other.english.replaceAll(`{${label}}`, "{count}");
          other.values.delete(label);
          break;
        }
        return emit("tn", other.english, other.values, (key) => {
          if (!counting) {
            register(`${key}.one`, one.english, shortName(file), kind);
            register(`${key}.other`, other.english, shortName(file), kind);
          }
          return `tn(${JSON.stringify(key)}, ${count}, { one: ${JSON.stringify(one.english)}, other: ${JSON.stringify(other.english)} }`;
        });
      }
      const yes = build("yes");
      const no = build("no");
      const both = `${print(first.condition)} ? ${emit(name, yes.english, yes.values)} : ${emit(name, no.english, no.values)}`;
      return jsx ? both : `(${both})`;
    }
    if (choices.length) doubtful.push(`${place(node)} several choices: ${build(null).english}`);
    const { english, values } = build(null);
    return emit(name, english, values);
  };

  const jsxChildren = (node) => {
    const items = node.children.map((child) => {
      if (ts.isJsxText(child)) return { child, text: jsxText(source.slice(child.pos, child.end)), raw: source.slice(child.pos, child.end) };
      if (ts.isJsxExpression(child)) {
        if (!child.expression) return { child, stop: true };
        if (ts.isStringLiteralLike(child.expression)) return { child, text: child.expression.text, quoted: true };
        if (isLabelCall(child.expression)) return { child, stop: true };
        if (isPlainValue(child.expression)) return { child, value: { expression: child.expression, rich: false } };
        return { child, stop: true };
      }
      if (ts.isJsxElement(child) && INLINE_TAGS.has(child.openingElement.tagName.getText())) {
        return { child, value: { expression: child, rich: true } };
      }
      return { child, stop: true };
    });
    let out = "";
    let index = 0;
    while (index < items.length) {
      let end = index;
      while (end < items.length && !items[end].stop) end += 1;
      let run = items.slice(index, end);
      const isWords = (item) => item.text !== undefined && hasWords(item.text);
      if (!run.some(isWords)) {
        out += run.map((item) => print(item.child)).join("");
      } else {
        // A bold name before a capital letter is a heading, not part of the sentence.
        let first = 0;
        let last = run.length - 1;
        const wordsAfter = (from) => run.slice(from + 1).map((item) => item.text ?? "").join("");
        while (!isWords(run[first])) {
          const item = run[first];
          if (item.value && !/^\s*\n/.test(run[first + 1]?.raw ?? "") && /^[^\p{Lu}]*\p{Ll}/u.test(wordsAfter(first)) && !/^\s*[·|]/.test(run[first + 1]?.text ?? "")) break;
          first += 1;
        }
        const wordsBefore = (from) => run.slice(0, from).map((item) => item.text ?? "\u0000").join("");
        while (last > first && !isWords(run[last])) {
          const before = wordsBefore(last);
          if (run[last].value && !/[.!?]\s*$/.test(before) && !(run[last].value.rich && !/ $/.test(before))) break;
          if (run[last].text !== undefined && /^\s*[.,;:)?!]/.test(run[last].text) && run[last - 1].value) break;
          last -= 1;
        }
        const body = run.slice(first, last + 1);
        if (body.some((item) => markedNotALabel(item.child, file))) {
          out += run.map((item) => print(item.child)).join("");
        } else {
          out += run.slice(0, first).map((item) => print(item.child)).join("");
          const head = body[0].raw?.match(/^\s*(?:· )?/)[0] ?? "";
          const tail = (body.at(-1).raw?.match(/\s*$/) ?? [""])[0];
          const parts = body.map((item) => (item.text !== undefined ? item.text : item.value));
          if (head.trim()) parts[0] = parts[0].replace(/^\s*· /, "");
          const quotedLead = body[0].quoted && /^\s/.test(body[0].text) ? '{" "}' : "";
          const quotedTail = body.at(-1).quoted && /\s$/.test(body.at(-1).text) ? '{" "}' : "";
          out += `${head}${quotedLead}{${call(parts, body.find(isWords).child, true)}}${quotedTail}${tail}`;
          out += run.slice(last + 1).map((item) => print(item.child)).join("");
        }
      }
      if (end < items.length) out += print(items[end].child);
      index = end + 1;
    }
    return out;
  };

  const replaceNode = (node) => {
    if (isLabelCall(node)) {
      // Leave the label itself; its values may still hold text.
      const at = node.arguments[node.expression.text === "tn" ? 3 : 2];
      if (!at) return source.slice(node.getStart(file), node.end);
      return source.slice(node.getStart(file), at.getStart(file)) + print(at) + source.slice(at.end, node.end);
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const inside = jsxChildren(node);
      const open = ts.isJsxElement(node) ? node.openingElement : node.openingFragment;
      const close = ts.isJsxElement(node) ? node.closingElement : node.closingFragment;
      return print(open) + inside + source.slice(close.getStart(file), close.end);
    }
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
    if (!literal && !ts.isTemplateExpression(node)) return null;
    const parts = literal
      ? [node.text]
      : [node.head.text, ...node.templateSpans.flatMap((span) => [{ expression: span.expression, rich: false }, span.literal.text])];
    const words = parts.filter((part) => typeof part === "string").join(" ");
    if (!hasWords(words)) return null;
    // "PO-…" and "report-….csv" are codes and names, whatever they feed.
    const to = destination(node);
    if (to === "code" || markedNotALabel(node, file) || isFixedValue(node)) {
      if (to !== "code" && looksLikeText(words)) doubtful.push(`${place(node)} fixed value or marked: ${words}`);
      return null;
    }
    if (/^[a-z][\w-]*(:[\w-]+)+$|^[a-z]+([A-Z]\w*)+$|^[./#]|^https?:|^--|^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(words.trim())) return null;
    // Names for code: "http_404", "payment-run-reason", "approval.approved", "useToast must…".
    if (/^use[A-Z]/.test(words) || (!/\s/.test(words.trim()) && /^[a-z]/.test(words) && /[_.]\w|-.*-/.test(words.trim() + "x"))) return null;
    if (/queries\.ts$/.test(file.fileName) && /^[a-z-]+$/.test(words)) return null;
    if (parts.length > 1 && !/\s/.test(words.trim()) && /-/.test(words) && !/[A-Z]/.test(words)) return null;
    if (to === "unknown" && !looksLikeText(words)) {
      if (/[A-Z]/.test(words)) doubtful.push(`${place(node)} ${words}`);
      return null;
    }
    const attributeText = ts.isJsxAttribute(node.parent);
    const lead = typeof parts[0] === "string" ? parts[0].match(/^\s*(?:· )?/)[0] : "";
    const last = parts.at(-1);
    const trail = typeof last === "string" && hasWords(words) ? last.match(/\s*$/)[0] : "";
    const inner = parts.map((part) => (typeof part === "string" && attributeText ? decode(part) : part));
    if (lead.trim()) inner[0] = inner[0].slice(lead.length);
    const made = call(inner, node, false);
    const spaced = lead || trail ? "`" + lead + "${" + made + "}" + trail + "`" : made;
    return attributeText ? `{${spaced}}` : spaced;
  };

  const out = source.slice(0, file.getStart(file)) + print(file) + source.slice(file.endOfFileToken.end);
  return { out, used };
}

function addImport(text, used, file) {
  const already = text.match(/import \{ ([^}]*) \} from "@\/lib\/labels";\n/);
  const names = [...new Set([...(already?.[1].split(", ") ?? []), ...used])].sort();
  const line = `import { ${names.join(", ")} } from "@/lib/labels";\n`;
  if (already) return text.replace(already[0], line);
  const imports = file.statements.filter(ts.isImportDeclaration);
  const matching = [...text.matchAll(/^import [^;]*? from "(@\/lib\/[^"]+)";\n/gm)].find((match) => match[1] > "@/lib/labels");
  if (matching) return text.slice(0, matching.index) + line + text.slice(matching.index);
  const alias = [...text.matchAll(/^import [^;]*? from "@\/[^"]+";\n/gm)].at(-1);
  if (alias) return text.slice(0, alias.index + alias[0].length) + line + text.slice(alias.index + alias[0].length);
  if (imports.length) {
    const end = text.indexOf("\n", imports.at(-1).end) + 1;
    return `${text.slice(0, end)}\n${line}${text.slice(end)}`;
  }
  return `${line}\n${text}`;
}

// --- Status words from the server ------------------------------------------------

/** HTTP and database words that look like codes but are never shown. */
const NOT_SHOWN = /^(GET|POST|PUT|PATCH|DELETE|CASCADE|RESTRICT|SET NULL)$/;

/**
 * Codes such as PARTIALLY_RECEIVED are shown through sentenceCase(). They come
 * from the API contract, the database models, and codes that both the screens
 * and the server use.
 */
function collectCodes() {
  const contract = JSON.parse(fs.readFileSync("openapi.json", "utf8"));
  const codes = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      for (const code of value.enum ?? []) if (typeof code === "string") codes.add(code);
      if (typeof value.const === "string") codes.add(value.const);
      Object.values(value).forEach(visit);
    }
  };
  visit(contract.components);
  visit(contract.paths);

  const quoted = (text) => [...text.matchAll(/["']([A-Z][A-Z0-9_]{2,})["']/g)].map((match) => match[1]);
  const server = new Set();
  const domains = "../backend/app/domains";
  for (const file of fs.readdirSync(domains, { recursive: true })) {
    if (!file.endsWith(".py")) continue;
    const text = fs.readFileSync(`${domains}/${file}`, "utf8");
    // Names listed in __all__ are Python constants, not codes.
    const words = quoted(text).filter(
      (word) => !new RegExp(`^${word}\\b(?!.*["']${word}["'])`, "m").test(text),
    );
    words.forEach((word) => server.add(word));
    if (file.endsWith("models.py")) words.forEach((word) => codes.add(word));
  }
  for (const file of sources) for (const word of quoted(file.text)) if (server.has(word)) codes.add(word);

  for (const code of codes) {
    if (isCapitals(code) && !NOT_SHOWN.test(code)) {
      register(`code.${code.toLowerCase()}`, plainCase(code.replaceAll("_", " ")), "status words", "status");
    }
  }
}

// --- Run ---------------------------------------------------------------------------

for (const file of sources) collect(file);
if (fs.existsSync("openapi.json")) collectCodes();

const inScope = (file) => !named.length || named.includes(shortName(file));
const targets = sources.filter(inScope);
if (wrap || check || unsure) {
  counting = true;
  // Every screen counts here, so that text used in several areas shares one key.
  for (const file of sources) transformFile(file);
  counting = false;
  newKeys.clear();
  found.length = 0;
  doubtful.length = 0;
  for (const file of targets) {
    const { out, used } = transformFile(file);
    if (wrap && used.size) fs.writeFileSync(file.fileName, addImport(out, used, file));
  }
}
if (unsure) doubtful.forEach((line) => console.log(line));
if (args.includes("--list")) found.forEach((line) => console.log(`+ ${line}`));
if (wrap) console.log(`${found.length} piece(s) of text moved into labels. Run this script again without --wrap to rebuild the catalogue.`);

if (!wrap && !unsure) {
  const placeholders = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();
  const labels = [...byKey]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { english, where, kinds }]) => ({
      key,
      english,
      kind: [...kinds].sort().join(", "),
      used_in: [...where].sort().slice(0, 5),
      placeholders: placeholders(english),
    }));
  // One label per line keeps changes easy to review and to merge.
  const next = `{"labels": [\n${labels.map((label) => JSON.stringify(label)).join(",\n")}\n]}\n`;
  const screens = `{"screens": [\n${collectScreens()
    .map(({ page, panels, shared, ...screen }) => {
      const groups = Object.entries({ page, panels, shared }).map(([group, keys]) => `${JSON.stringify(group)}: ${JSON.stringify(keys)}`);
      return `${JSON.stringify(screen).slice(0, -1)},\n  ${groups.join(",\n  ")}}`;
    })
    .join(",\n")}\n]}\n`;
  if (check) {
    found.forEach((line) => console.log(`not a label yet: ${line}`));
    // Status words also change with the server's code, which must not fail an
    // unrelated screen change. They catch up on the next rebuild.
    const ofScreens = (list) => JSON.stringify(list.filter((label) => !label.key.startsWith("code.")));
    const listed = fs.existsSync(SCREENS) ? fs.readFileSync(SCREENS, "utf8").replaceAll("\r\n", "\n") : "";
    if (ofScreens(labels) !== ofScreens(catalogue) || listed !== screens) problems.push("The label catalogue is out of date. Run: node scripts/labels.mjs");
    problems.forEach((line) => console.log(line));
    if (found.length || problems.length) process.exit(1);
    console.log(`${labels.length} labels, all in step.`);
  } else {
    problems.forEach((line) => console.log(line));
    if (problems.length) process.exit(1);
    fs.mkdirSync(CATALOGUE.slice(0, CATALOGUE.lastIndexOf("/")), { recursive: true });
    fs.writeFileSync(CATALOGUE, next);
    fs.writeFileSync(SCREENS, screens);
    console.log(`${labels.length} labels written to the catalogue.`);
  }
}
