import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { builtinModules } from "node:module";
// Usage: bun scripts/check-boundary.ts [project-root]; defaults to the current directory.
// Runtime code may import only relative files, Node builtins, bun: modules and file-scoped, exact-pinned dependencies.
const root = process.argv[2] ?? ".";
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
const errors: string[] = [];
const allowedDependencies = new Map([
  ["@staix/cli-output", { file: join("src", "cli-output.ts"), version: "0.1.6" }],
  ["@staix/agent-hosts", { file: join("src", "setup.ts"), version: "0.7.0" }],
  ["@staix/mcp-stdio", { file: join("src", "mcp.ts"), version: "1.2.1" }],
]);
const ttyModules = new Set(["readline", "readline/promises", "tty"]);
function inspect(dir: string, runtime: boolean) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { inspect(file, runtime); continue; }
    if (!/\.(?:[cm]?ts|[cm]?js)$/.test(file)) continue;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const sourcePath = relative(root, file);
    function visit(node: ts.Node) {
      if (runtime && sourcePath !== join("src", "cli.ts") && sourcePath !== join("src", "session.ts")) {
        const property = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
        if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          ts.isIdentifier(node.expression) && node.expression.text === "process" &&
          (property === "env" || property === "cwd" || property === "chdir"))
          errors.push(`${file}: use scoped environment or cwd helpers for MCP-reachable code`);
      }
      // Bun 1.5 makes Bun.fetch read-only, so the test preload can guard only the global fetch (#300).
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        ts.isIdentifier(node.expression) && node.expression.text === "Bun" &&
        (ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined) === "fetch")
        errors.push(`${file}: use the global fetch, not Bun.fetch`);
      if (ts.isCallExpression(node)) {
        let callee: ts.Expression = node.expression;
        while (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee) ||
          ts.isAsExpression(callee) || ts.isTypeAssertionExpression(callee) || ts.isSatisfiesExpression(callee)) callee = callee.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text
          : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text
          : ts.isIdentifier(callee) ? callee.text : undefined;
        if (name === "setRawMode") errors.push(`${file}: forbidden TTY call setRawMode`);
      }
      let spec: ts.Expression | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) spec = node.arguments[0];
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) spec = node.moduleReference.expression;
      if (spec && ts.isStringLiteralLike(spec) && ttyModules.has(spec.text.replace(/^node:/, ""))) {
        errors.push(`${file}: forbidden TTY dependency ${spec.text}`);
      } else if (spec && runtime) {
        if (!ts.isStringLiteral(spec)) errors.push(`${file}: nonliteral import`);
        else if (!(spec.text.startsWith(".") || builtins.has(spec.text) || spec.text.startsWith("bun:") || allowedDependencies.get(spec.text)?.file === relative(root, file))) errors.push(`${file}: forbidden dependency ${spec.text}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
inspect(join(root, "src"), true);
inspect(join(root, "bin"), false);
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (Object.keys(pkg.dependencies ?? {}).length !== allowedDependencies.size) {
  errors.push("unexpected runtime dependency count");
}
for (const [name, { version }] of allowedDependencies) {
  if (pkg.dependencies?.[name] !== version) errors.push(`runtime dependency ${name} must be pinned to ${version}`);
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log("boundary: ok");
