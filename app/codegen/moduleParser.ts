// A REAL parser for the modules a widget build writes.
//
// The syntax check used to be `new Function(source)`, which the Workers runtime refuses
// ("Code generation from strings disallowed"). The refusal was read as "cannot tell, let it
// through", so on the server — every platform build — the verifier reported a module that
// does not parse as clean, and the user met the error in the widget. acorn parses without
// evaluating, so it works in a Worker, and it yields the line and the module's real bindings.
//
// Loaded in two ways, because acorn must not join the app's first-load bundle:
//   * the server installs it at boot (server/plugins/moduleParser.ts);
//   * the browser's own build loop imports this file on demand (useWidgetAI).
// Until it is installed, ~/codegen/moduleSyntax keeps its old best-effort check.

import { parse } from 'acorn'
import { installModuleParser, type ModuleFacts } from './moduleSyntax'

interface Node { type: string, start: number, end: number, [key: string]: unknown }

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string'

/** The names a binding pattern introduces (`a`, `{ a, b: c }`, `[d, ...e]`, `f = 1`). */
function bindPattern(node: unknown, add: (name: string) => void): void {
  if (!isNode(node)) return
  switch (node.type) {
    case 'Identifier': add(node.name as string); break
    case 'ObjectPattern': for (const p of node.properties as Node[]) bindPattern(p.type === 'Property' ? p.value : p, add); break
    case 'ArrayPattern': for (const e of node.elements as unknown[]) bindPattern(e, add); break
    case 'AssignmentPattern': bindPattern(node.left, add); break
    case 'RestElement': bindPattern(node.argument, add); break
  }
}

/** A child that is a property or label NAME rather than a reference to a variable. */
function isNameOnly(parent: Node, key: string): boolean {
  if (key === 'key') return !parent.computed && !(parent.type === 'Property' && parent.shorthand)
  if (key === 'property') return parent.type === 'MemberExpression' && !parent.computed
  if (key === 'label') return true
  return parent.type === 'MetaProperty' || parent.type === 'ImportSpecifier' || parent.type === 'ExportAllDeclaration'
}

const nameOf = (n: unknown): string => (isNode(n) ? String(n.name ?? n.value ?? '') : '')

/** Parse one ES module. A syntax error comes back as `error`, never as a throw. */
export function parseModule(code: string): ModuleFacts {
  const declared = new Set<string>()
  const referenced = new Map<string, number>()
  const exported = new Set<string>()
  const imports: ModuleFacts['imports'] = []
  const reExportsAll: string[] = []
  let root: Node
  try {
    root = parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true }) as unknown as Node
  } catch (err) {
    const e = err as { message?: string, loc?: { line: number } }
    const line = e.loc?.line
    return {
      error: `${(e.message ?? 'syntax error').replace(/\s*\(\d+:\d+\)$/, '')}${line ? ` (line ${line})` : ''}`,
      ...(line ? { errorLine: line } : {}),
      declared, referenced, exported, imports, reExportsAll
    }
  }
  const declare = (name: string) => { declared.add(name) }

  // Every name declared ANYWHERE in the module counts as declared: no scope analysis, so a
  // name is only ever reported when nothing in the file could possibly bind it.
  const visit = (node: Node, parent: Node | null, key: string): void => {
    switch (node.type) {
      case 'VariableDeclarator': bindPattern(node.id, declare); break
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        bindPattern(node.id, declare)
        for (const p of node.params as unknown[]) bindPattern(p, declare)
        break
      case 'ClassDeclaration': case 'ClassExpression': bindPattern(node.id, declare); break
      case 'CatchClause': bindPattern(node.param, declare); break
      case 'ImportDeclaration': {
        const source = nameOf(node.source)
        const names: string[] = []
        for (const s of node.specifiers as Node[]) {
          bindPattern(s.local, declare)
          if (s.type === 'ImportSpecifier') names.push(nameOf(s.imported))
          else if (s.type === 'ImportDefaultSpecifier') names.push('default')
        }
        imports.push({ source, names })
        return
      }
      case 'ExportAllDeclaration':
        if (node.exported) exported.add(nameOf(node.exported))
        else reExportsAll.push(nameOf(node.source))
        return
      case 'ExportDefaultDeclaration': exported.add('default'); break
      case 'ExportNamedDeclaration': {
        const decl = node.declaration as Node | null
        if (decl?.type === 'VariableDeclaration') for (const d of decl.declarations as Node[]) bindPattern(d.id, (n) => exported.add(n))
        else if (decl) exported.add(nameOf(decl.id))
        for (const s of node.specifiers as Node[]) exported.add(nameOf(s.exported))
        if (node.source) {
          imports.push({ source: nameOf(node.source), names: (node.specifiers as Node[]).map((s) => nameOf(s.local)) })
          return
        }
        // acorn already rejects `export { x }` for an x that is not declared.
        if (!decl) return
        break
      }
      case 'UnaryExpression':
        // `typeof maybeMissing` is the one legal way to mention a name that does not exist.
        if (node.operator === 'typeof' && isNode(node.argument) && node.argument.type === 'Identifier') return
        break
      case 'Identifier':
        if (!parent || !isNameOnly(parent, key)) {
          const name = node.name as string
          if (!referenced.has(name)) referenced.set(name, (node.loc as { start: { line: number } }).start.line)
        }
        return
    }
    for (const k in node) {
      if (k === 'loc' || k === 'type') continue
      const v = node[k]
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c, node, k) } else if (isNode(v)) visit(v, node, k)
    }
  }
  visit(root, null, '')
  for (const name of declared) referenced.delete(name)
  return { error: null, declared, referenced, exported, imports, reExportsAll }
}

/** Make this parser the one every lint and file tool uses. Idempotent. */
export function installAcornParser(): void {
  installModuleParser(parseModule)
}
