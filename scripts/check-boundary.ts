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
  ["@staix/cli-output", { file: join("src", "cli-output.ts"), version: "0.1.5" }],
  ["@staix/agent-hosts", { file: join("src", "setup.ts"), version: "0.6.0" }],
  ["@staix/mcp-stdio", { file: join("src", "mcp.ts"), version: "1.2.1" }],
]);
function inspect(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { inspect(file); continue; }
    if (!file.endsWith(".ts")) continue;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const sourcePath = relative(root, file);
    function visit(node: ts.Node) {
      if (sourcePath !== join("src", "cli.ts") && sourcePath !== join("src", "session.ts")) {
        const property = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
        if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          ts.isIdentifier(node.expression) && node.expression.text === "process" &&
          (property === "env" || property === "cwd" || property === "chdir"))
          errors.push(`${file}: use scoped environment or cwd helpers for MCP-reachable code`);
      }
      let spec: ts.Expression | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) spec = node.arguments[0];
      if (spec) {
        if (!ts.isStringLiteral(spec)) errors.push(`${file}: nonliteral import`);
        else if (!(spec.text.startsWith(".") || builtins.has(spec.text) || spec.text.startsWith("bun:") || allowedDependencies.get(spec.text)?.file === relative(root, file))) errors.push(`${file}: forbidden dependency ${spec.text}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
inspect(join(root, "src"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (Object.keys(pkg.dependencies ?? {}).length !== allowedDependencies.size) {
  errors.push("unexpected runtime dependency count");
}
for (const [name, { version }] of allowedDependencies) {
  if (pkg.dependencies?.[name] !== version) errors.push(`runtime dependency ${name} must be pinned to ${version}`);
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log("boundary: ok");
