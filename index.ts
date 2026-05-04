import { defineNuxtModule } from '@nuxt/kit'
import { NodeTypes, createObjectExpression, createObjectProperty, createSimpleExpression } from '@vue/compiler-dom'
import type {
  AttributeNode,
  DirectiveNode,
  ElementNode,
  NodeTransform,
  Property,
  SimpleExpressionNode,
  TemplateChildNode
} from '@vue/compiler-core'
import path from 'node:path'
import fs from 'node:fs'
import { translateSlug, type TranslationResult } from './translate'

// ─── which tags to instrument ─────────────────────────────────────────────────

const INTERACTIVE_TAGS = new Set([
  // native HTML
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'label',
  'details',
  'summary',
  'dialog',

  // Ant Design Vue — only truly interactive, no layout wrappers
  'a-button',
  'a-input',
  'a-input-password',
  'a-input-number',
  'a-input-search',
  'a-textarea',
  'a-select',
  'a-select-option',
  'a-checkbox',
  'a-checkbox-group',
  'a-radio',
  'a-radio-button',
  'a-radio-group',
  'a-switch',
  'a-slider',
  'a-rate',
  'a-date-picker',
  'a-range-picker',
  'a-time-picker',
  'a-upload',
  'a-pagination',
  'a-tabs',
  'a-tab-pane',
  'a-menu-item',
  'a-sub-menu',
  'a-dropdown',
  'a-popconfirm',
  'a-auto-complete',
  'a-cascader',
  'a-tree-select',
  'a-tree-node',
  'a-transfer',

  // Nuxt / Vue Router
  'nuxt-link',
  'router-link',

  'a-modal',
  'a-drawer'
])

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'tab',
  'menuitem',
  'switch',
  'option',
  'combobox',
  'treeitem'
])

const INLINE_TAGS = new Set(['span', 'strong', 'em', 'i', 'b', 'small', 'abbr', 'bdi'])

const MAX_SLUG_LEN = 40
const GENERIC_EXPR_ROOTS = new Set([
  'ctx',
  'props',
  'prop',
  'state',
  'data',
  'form',
  'form-data',
  'model',
  'value',
  'item',
  'record',
  'row',
  'pane',
  'tab',
  'index',
  'idx',
  'i',
  'j',
  'k'
])

// ─── element map (stability layer) ───────────────────────────────────────────
// "pages/login.vue" → { "a-button:0": "login__button-sign-in" }
// This file is your source of truth — IDs never change after first generation

type FileMap = Record<string, string>
type GlobalMap = Record<string, FileMap>

let globalMap: GlobalMap = {}
let mapPath = ''
let mapDirty = false

function loadMap(rootDir: string) {
  mapPath = path.join(rootDir, 'modules', 'auto-test-ids', 'test-ids.map.json')
  if (fs.existsSync(mapPath)) {
    try {
      globalMap = JSON.parse(fs.readFileSync(mapPath, 'utf-8'))
    } catch {
      console.warn('[auto-test-ids] Could not parse test-ids.map.json, starting fresh')
      globalMap = {}
    }
  }
}

function saveMap() {
  if (!mapDirty) return
  const sorted: GlobalMap = {}
  for (const file of Object.keys(globalMap).sort()) {
    sorted[file] = {}
    for (const key of Object.keys(globalMap[file]).sort()) {
      sorted[file][key] = globalMap[file][key]
    }
  }
  fs.writeFileSync(mapPath, JSON.stringify(sorted, null, 2) + '\n', 'utf-8')
  mapDirty = false
}

function storeId(file: string, key: string, id: string) {
  globalMap[file] ??= {}
  globalMap[file][key] = id
  mapDirty = true
}

function getStoredId(file: string, key: string): string | null {
  return globalMap[file]?.[key] ?? null
}

// ─── translations audit ───────────────────────────────────────────────────────
// Lets you review what was dictionary-translated vs transliterated
// Transliteration entries = your TODO list for extending ru-en.ts

interface AuditEntry {
  output: string
  method: 'dictionary' | 'transliteration' | 'untranslated'
  usedIn: string[]
}
type AuditMap = Record<string, AuditEntry>

let auditMap: AuditMap = {}
let auditPath = ''
let auditDirty = false

function loadAudit(rootDir: string) {
  auditPath = path.join(rootDir, 'modules', 'auto-test-ids', 'test-ids.translations.json')
  if (fs.existsSync(auditPath)) {
    try {
      auditMap = JSON.parse(fs.readFileSync(auditPath, 'utf-8'))
    } catch {
      auditMap = {}
    }
  }
}

function recordTranslation(result: TranslationResult, file: string) {
  if (result.method === 'latin') return // latin needs no review

  const existing = auditMap[result.input]
  if (existing) {
    if (!existing.usedIn.includes(file)) {
      existing.usedIn.push(file)
      auditDirty = true
    }
    return
  }

  auditMap[result.input] = {
    output: result.output ?? '⚠️ NOT TRANSLATED',
    method: result.method,
    usedIn: [file]
  }
  auditDirty = true
}

function saveAudit() {
  if (!auditDirty) return
  // sort: untranslated first, then dictionary
  const entries = Object.entries(auditMap).sort(([, a], [, b]) => {
    if (a.method === b.method) return 0
    return a.method === 'untranslated' ? -1 : 1
  })
  const sorted: AuditMap = {}
  for (const [key, val] of entries) {
    sorted[key] = { ...val, usedIn: [...val.usedIn].sort() }
  }
  fs.writeFileSync(auditPath, JSON.stringify(sorted, null, 2) + '\n', 'utf-8')
  auditDirty = false
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function relPath(filename: string, rootDir: string): string {
  return path.relative(rootDir, filename).replace(/\\/g, '/')
}

function toKebabCase(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

function fileSlug(filename: string): string {
  return toKebabCase(path.basename(filename, path.extname(filename)))
}

function normalizeTag(tag: string): string {
  return tag
    .replace(/^a-/, '')
    .replace(/^nuxt-/, '')
    .replace(/^router-/, '')
}

function truncate(slug: string): string {
  if (slug.length <= MAX_SLUG_LEN) return slug
  // cut at word boundary — never leave a trailing dash
  return slug.slice(0, MAX_SLUG_LEN).replace(/-[^-]*$/, '')
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)
}

function mergeTagAndSlug(prefix: string, tag: string, slug: string): string {
  if (slug === tag) return prefix
  if (slug.startsWith(`${tag}-`)) {
    return `${prefix}-${slug.slice(tag.length + 1)}`
  }

  const tagTokens = tag.split('-').filter(Boolean)
  const slugTokens = slug.split('-').filter(Boolean)
  const maxOverlap = Math.min(tagTokens.length, slugTokens.length)

  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    const tagSuffix = tagTokens.slice(-overlap).join('-')
    const slugPrefix = slugTokens.slice(0, overlap).join('-')

    if (tagSuffix !== slugPrefix) continue

    const remainder = slugTokens.slice(overlap).join('-')
    return remainder ? `${prefix}-${remainder}` : prefix
  }

  return `${prefix}-${slug}`
}

function combineSlugs(...parts: Array<string | null | undefined>): string | null {
  const tokens = parts
    .filter(Boolean)
    .flatMap(part => String(part).split('-'))
    .filter(Boolean)
    .filter((token, index, arr) => index === 0 || token !== arr[index - 1])

  if (!tokens.length) return null

  // prevents "password-password", "login-login" etc.
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const token of tokens) {
    if (!seen.has(token)) {
      seen.add(token)
      deduped.push(token)
    }
  }

  return truncate(deduped.join('-'))
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

type SourceBackedNode =
  | {
      loc?: {
        source?: string
      } | null
    }
  | null
  | undefined

function isAttributeNode(prop: AttributeNode | DirectiveNode | undefined): prop is AttributeNode {
  return prop?.type === NodeTypes.ATTRIBUTE
}

function isDirectiveNode(prop: AttributeNode | DirectiveNode | undefined): prop is DirectiveNode {
  return prop?.type === NodeTypes.DIRECTIVE
}

function isSimpleExpressionNode(
  exp: DirectiveNode['arg'] | DirectiveNode['exp'] | undefined
): exp is SimpleExpressionNode {
  return exp?.type === NodeTypes.SIMPLE_EXPRESSION
}

function openTagSource(node: SourceBackedNode): string {
  const source = typeof node?.loc?.source === 'string' ? node.loc.source : ''
  const match = source.match(/^<[^>]+>/)
  return match?.[0] ?? ''
}

function normalizeOpenTagSource(node: SourceBackedNode): string {
  return openTagSource(node)
    .replace(/\sdata-testid=(['"])[\s\S]*?\1/g, '')
    .replace(/\s(:|v-bind:)?data-testid=(['"])[\s\S]*?\2/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function hashString(value: string): string {
  let hash = 5381
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 33) ^ value.charCodeAt(i)
  }
  return (hash >>> 0).toString(36)
}

function rawStaticAttr(node: ElementNode, name: string): string | null {
  const source = openTagSource(node)
  if (!source) return null

  const pattern = new RegExp(`(?:\\s|^)${escapeRegExp(name)}=(['"])([\\s\\S]*?)\\1`)
  const match = source.match(pattern)
  return match?.[2]?.trim() || null
}

function rawBoundAttr(node: ElementNode, name: string): string | null {
  const source = openTagSource(node)
  if (!source) return null

  const patterns = [
    new RegExp(`(?:\\s|^):${escapeRegExp(name)}=(['"])([\\s\\S]*?)\\1`),
    new RegExp(`(?:\\s|^)v-bind:${escapeRegExp(name)}=(['"])([\\s\\S]*?)\\1`)
  ]

  for (const pattern of patterns) {
    const match = source.match(pattern)
    if (match?.[2]?.trim()) return match[2].trim()
  }

  return null
}

function normalizeExpression(expr: string): string {
  return expr
    .replace(/^_?unref\((.*)\)$/, '$1')
    .replace(/^_ctx\./, '')
    .replace(/\?\./g, '.')
    .replace(/\[['"]([^'"]+)["']]/g, '.$1')
    .replace(/\[[^]]*]/g, '')
    .trim()
}

function expressionSlug(expr: string): string | null {
  const content = normalizeExpression(expr)
  if (!content) return null

  if (/^(true|false|null|\d+)$/.test(content)) {
    return content === 'null' ? null : content
  }

  const parts: string[] = []
  const tokenPattern = /(['"`])([\s\S]*?)\1|[A-Za-z_][A-Za-z0-9_]*|\d+/g
  let match: RegExpExecArray | null

  while ((match = tokenPattern.exec(content)) !== null) {
    const raw = match[2] ?? match[0]
    const chunks = raw
      .split(/[^A-Za-z0-9_]+/)
      .map(chunk => toKebabCase(chunk))
      .filter(Boolean)
      .filter(chunk => !GENERIC_EXPR_ROOTS.has(chunk))

    parts.push(...chunks)
  }

  if (!parts.length) return null
  return truncate(parts.join('-'))
}

function translatedSlug(text: string | null, file: string): string | null {
  if (!text) return null
  const result = translateSlug(text)
  recordTranslation(result, file)
  return result.output ? truncate(result.output) : null
}

// ─── text / prop extraction ───────────────────────────────────────────────────

function extractText(children: TemplateChildNode[]): string {
  const parts: string[] = []
  for (const child of children) {
    if (child.type === NodeTypes.TEXT) {
      parts.push(child.content.trim())
    } else if (
      child.type === NodeTypes.ELEMENT && // ← type guard, narrows to ElementNode
      INLINE_TAGS.has((child as ElementNode).tag)
    ) {
      parts.push(extractText((child as ElementNode).children))
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function staticProp(node: ElementNode, ...names: string[]): string | null {
  for (const name of names) {
    const p = node.props?.find((prop): prop is AttributeNode => isAttributeNode(prop) && prop.name === name)
    if (p?.value?.content) return p.value.content

    const raw = rawStaticAttr(node, name)
    if (raw) return raw
  }
  return null
}

function boundExpr(node: ElementNode, ...names: string[]): string | null {
  for (const name of names) {
    const p = node.props?.find(
      (prop): prop is DirectiveNode =>
        isDirectiveNode(prop) &&
        prop.name === 'bind' &&
        isSimpleExpressionNode(prop.arg) &&
        prop.arg.content === name &&
        (!prop.exp || isSimpleExpressionNode(prop.exp))
    )
    const expr = directiveExprContent(p)
    if (expr) return expr

    const raw = rawBoundAttr(node, name)
    if (raw) return raw
  }

  return null
}

function directiveExprContent(dir: DirectiveNode | undefined): string | null {
  if (dir?.exp && isSimpleExpressionNode(dir.exp) && dir.exp.content.trim()) {
    return dir.exp.content.trim()
  }

  if (typeof dir?.exp?.loc?.source === 'string' && dir.exp.loc.source.trim()) {
    return dir.exp.loc.source.trim()
  }

  if (typeof dir?.loc?.source === 'string') {
    const match = dir.loc.source.match(/=(['"])([\s\S]*?)\1$/)
    if (match?.[2]?.trim()) return match[2].trim()
  }

  return null
}

/** v-model:value="form.login" → "login" */
function vmodelSlug(node: ElementNode): string | null {
  const dir = node.props?.find((prop): prop is DirectiveNode => isDirectiveNode(prop) && prop.name === 'model')
  const expr = directiveExprContent(dir)
  if (!expr) return null
  return expressionSlug(expr)
}

function boundLinkSlug(node: ElementNode): string | null {
  if (!['a', 'nuxt-link', 'router-link'].includes(node.tag)) return null

  const p = node.props?.find(
    (prop): prop is DirectiveNode =>
      isDirectiveNode(prop) &&
      prop.name === 'bind' &&
      isSimpleExpressionNode(prop.arg) &&
      prop.arg.content === 'to' &&
      (!prop.exp || isSimpleExpressionNode(prop.exp))
  )
  const expr = directiveExprContent(p)
  if (!expr) return null

  // ── handle ternary: condition ? '/path1' : '/path2' ──────────────────────
  // extract both branches and combine with "or"
  // authStore.isAdmin ? '/admin/dashboard' : '/dashboard'
  // → "admin-dashboard-or-dashboard"
  const ternary = expr.match(/\?(.+):(.+)$/)
  if (ternary) {
    const a = extractPathSlug(ternary[1].trim())
    const b = extractPathSlug(ternary[2].trim())
    if (a && b && a !== b) return truncate(`${a}-or-${b}`)
    return a || b || null
  }

  return extractPathSlug(expr)
}

/**
 * Extracts a readable slug from a path expression.
 * Handles both static strings and template literals with dynamic segments.
 *
 * '/reset'                    → "reset"
 * '"/users"'                  → "users"
 * '`/vms/${record.id}`'       → "vms-id"
 * '`/users/${id}/edit`'       → "users-id-edit"
 * '`/claim/${item.caseId}`'   → "claim-case-id"
 */
function extractPathSlug(expr: string): string | null {
  // strip surrounding quotes/backticks
  const cleaned = expr.replace(/^[`'"]+|[`'"]+$/g, '').trim()

  // split on ${...} to get alternating static/dynamic parts
  const parts: string[] = []

  const segments = cleaned.split(/\$\{([^}]+)}/)
  // segments = [staticPart, dynamicExpr, staticPart, dynamicExpr, ...]

  segments.forEach((seg, i) => {
    if (i % 2 === 0) {
      // static part: "/vms/" → "vms"
      const s = seg
        .replace(/^\/|\/$/g, '')
        .replace(/\//g, '-')
        .trim()
      if (s) parts.push(toKebabCase(s))
    } else {
      // dynamic part: "record.id" → "id", "item.caseId" → "case-id", "id" → "id"
      const dotIndex = seg.lastIndexOf('.')
      const word = dotIndex >= 0 ? seg.slice(dotIndex + 1) : seg
      const s = toKebabCase(word.trim())
      if (s) parts.push(s)
    }
  })

  if (!parts.length) return null
  const slug = parts
    .join('-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug ? truncate(slug) : null
}

/** :open="previewVisible" → "preview-visible" */
function boundProp(node: ElementNode, ...names: string[]): string | null {
  for (const name of names) {
    const expr = boundExpr(node, name)
    if (!expr) continue
    const slug = expressionSlug(expr)
    if (slug) return slug
  }
  return null
}

function propSlug(node: ElementNode, ...names: string[]): string | null {
  const staticValue = staticProp(node, ...names)
  if (staticValue) return truncate(toKebabCase(staticValue))

  const expr = boundExpr(node, ...names)
  return expr ? expressionSlug(expr) : null
}

function slotText(node: ElementNode, slotName: string): string | null {
  for (const child of node.children ?? []) {
    if (child.type !== NodeTypes.ELEMENT || child.tag !== 'template') continue

    const hasSlot = child.props?.some(prop => {
      if (isDirectiveNode(prop) && prop.name === 'slot') {
        return prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === slotName
      }

      return isAttributeNode(prop) && prop.name === `#${slotName}`
    })

    if (hasSlot) {
      const text = extractText(child.children ?? [])
      if (text) return text
    }
  }

  return null
}

function nearestAncestor(ancestors: ElementNode[], predicate: (node: ElementNode) => boolean): ElementNode | null {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    if (predicate(ancestors[i])) return ancestors[i]
  }
  return null
}

function formItemContextSlugs(ancestors: ElementNode[], file: string): string[] {
  const formItem = nearestAncestor(ancestors, node => node.tag === 'a-form-item')
  if (!formItem) return []

  return [
    propSlug(formItem, 'name', 'id'),
    translatedSlug(staticProp(formItem, 'label') || slotText(formItem, 'label'), file)
  ].filter((slug): slug is string => !!slug && isValidSlug(slug))
}

function panelContextSlugs(ancestors: ElementNode[], file: string): string[] {
  const panel = nearestAncestor(ancestors, node => ['a-tab-pane', 'a-collapse-panel'].includes(node.tag))
  if (!panel) return []

  return [
    propSlug(panel, 'key', 'tab', 'name'),
    translatedSlug(staticProp(panel, 'tab') || slotText(panel, 'header') || slotText(panel, 'tab'), file)
  ].filter((slug): slug is string => !!slug && isValidSlug(slug))
}

function branchContextSlug(ancestors: ElementNode[]): string | null {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const expr = ancestors[i].props
      ?.filter((prop): prop is DirectiveNode => isDirectiveNode(prop) && ['if', 'else-if'].includes(prop.name))
      .map(prop => directiveExprContent(prop))
      .find(Boolean)

    if (expr) return expressionSlug(expr)
  }

  return null
}

function applyTestIdToCodegenNode(el: ElementNode, testId: string) {
  const codegenNode = el.codegenNode
  if (!codegenNode || codegenNode.type !== NodeTypes.VNODE_CALL) return

  const property = createObjectProperty(
    createSimpleExpression('data-testid', true),
    createSimpleExpression(testId, true)
  )

  if (!codegenNode.props) {
    codegenNode.props = createObjectExpression([property])
    return
  }

  if (codegenNode.props.type === NodeTypes.JS_OBJECT_EXPRESSION) {
    const objectProps = codegenNode.props.properties
    const exists = objectProps?.some((prop: Property) => {
      if (prop.type !== NodeTypes.JS_PROPERTY) return false
      return prop.key?.type === NodeTypes.SIMPLE_EXPRESSION && prop.key.content === 'data-testid'
    })

    if (!exists) {
      objectProps.push(property)
    }
  }
}

function applyResolvedTestId(el: ElementNode, testId: string) {
  el.props.push({
    type: NodeTypes.ATTRIBUTE,
    name: 'data-testid',
    nameLoc: el.loc,
    value: { type: NodeTypes.TEXT, content: testId, loc: el.loc },
    loc: el.loc
  })
  applyTestIdToCodegenNode(el, testId)
}

function generateElementKey(node: ElementNode, ancestors: ElementNode[], file: string): string {
  const tag = node.tag
  const hint =
    propSlug(node, 'key', 'name', 'id') ||
    vmodelSlug(node) ||
    propSlug(node, 'value', 'checked-value', 'un-checked-value') ||
    (['a', 'nuxt-link', 'router-link'].includes(node.tag) ? linkSlug(node) : null) ||
    boundLinkSlug(node) ||
    clickHandlerSlug(node) ||
    formItemContextSlugs(ancestors, file)[0] ||
    panelContextSlugs(ancestors, file)[0] ||
    branchContextSlug(ancestors) ||
    'el'

  const seed = [
    normalizeOpenTagSource(node),
    ...formItemContextSlugs(ancestors, file),
    ...panelContextSlugs(ancestors, file),
    branchContextSlug(ancestors)
  ]
    .filter(Boolean)
    .join('||')

  return `${tag}:${hint}:${hashString(seed || `${tag}:${file}`)}`
}

/** to="/auth/reset" → "auth-reset", to="/" → "home" */
function linkSlug(node: ElementNode): string | null {
  const val = staticProp(node, 'to', 'href')
  if (!val) return null
  return truncate(toKebabCase(val.replace(/^\//, '').replace(/\//g, '-') || 'home'))
}

/**
 * Extracts function name from @click handler as last-resort signal
 * @click="saveDeduction(index)"       → "save-deduction"
 * @click="cancelEditDeduction(index)" → "cancel-edit-deduction"
 * @click="() => handleDelete(row.id)" → "handle-delete"
 * @click="logout"                     → "logout"
 */
function clickHandlerSlug(node: ElementNode): string | null {
  const clickDir = node.props?.find(
    (prop): prop is DirectiveNode =>
      isDirectiveNode(prop) &&
      prop.name === 'on' &&
      isSimpleExpressionNode(prop.arg) &&
      prop.arg.content === 'click' &&
      (!prop.exp || isSimpleExpressionNode(prop.exp))
  )
  const expr = directiveExprContent(clickDir)
  if (!expr) return null

  // skip generic wrappers that produce useless names
  const SKIP = new Set(['emit', '$emit', 'console', 'open', 'close'])

  // arrow function: "() => handleDelete(row.id)" → "handle-delete"
  const arrowMatch = expr.match(/=>\s*([A-Za-z$_][A-Za-z0-9_$]*)\s*\(/)
  if (arrowMatch && !SKIP.has(arrowMatch[1])) {
    return toKebabCase(arrowMatch[1])
  }

  // direct call: "saveDeduction(index)" → "save-deduction"
  const callMatch = expr.match(/^([A-Za-z$_][A-Za-z0-9_$]*)\s*\(/)
  if (callMatch && !SKIP.has(callMatch[1])) {
    return toKebabCase(callMatch[1])
  }

  // bare identifier: "logout" → "logout"
  const bareMatch = expr.match(/^([A-Za-z$_][A-Za-z0-9_$]*)$/)
  if (bareMatch && !SKIP.has(bareMatch[1])) {
    return toKebabCase(bareMatch[1])
  }

  return null
}

// ─── ID generation ────────────────────────────────────────────────────────────

function generateCandidateIds(node: ElementNode, ancestors: ElementNode[], filename: string, file: string): string[] {
  const component = fileSlug(filename)
  const tag = normalizeTag(node.tag)
  const prefix = `${component}__${tag}`
  const signals = [
    vmodelSlug(node),
    ['a-modal', 'a-drawer'].includes(node.tag) ? boundProp(node, 'open') : null,
    propSlug(node, 'name', 'id', 'key', 'tab'),
    propSlug(node, 'value', 'checked-value', 'un-checked-value'),
    translatedSlug(extractText(node.children ?? []), file),
    translatedSlug(staticProp(node, 'aria-label', 'label', 'alt'), file),
    translatedSlug(staticProp(node, 'placeholder', 'enter-button', 'checked-children', 'un-checked-children'), file),
    (() => {
      const type = staticProp(node, 'type', 'html-type')
      return type && type !== 'text' ? toKebabCase(type) : null
    })(),
    ['a', 'nuxt-link', 'router-link'].includes(node.tag) ? linkSlug(node) : null,
    boundLinkSlug(node),
    clickHandlerSlug(node)
  ].filter((slug): slug is string => !!slug && isValidSlug(slug))

  const contexts = [
    ...formItemContextSlugs(ancestors, file),
    ...panelContextSlugs(ancestors, file),
    branchContextSlug(ancestors)
  ].filter((slug): slug is string => !!slug && isValidSlug(slug))

  const candidates: string[] = []

  for (const signal of signals) {
    candidates.push(mergeTagAndSlug(prefix, tag, signal))
  }

  for (const context of contexts) {
    candidates.push(mergeTagAndSlug(prefix, tag, context))
    for (const signal of signals) {
      const combined = combineSlugs(context, signal)
      if (combined && isValidSlug(combined)) {
        candidates.push(mergeTagAndSlug(prefix, tag, combined))
      }
    }
  }

  return Array.from(new Set(candidates))
}

// ─── interactive-by-props detection ──────────────────────────────────────────

function isInteractiveByProps(node: ElementNode): boolean {
  return (
    node.props?.some(prop => {
      if (isDirectiveNode(prop) && prop.name === 'on') {
        const ev = prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION ? prop.arg.content : null
        return ev === 'click' || ev === 'keydown' || ev === 'keyup'
      }
      if (isAttributeNode(prop) && prop.name === 'role') {
        return INTERACTIVE_ROLES.has(prop.value?.content ?? '')
      }
      return false
    }) ?? false
  )
}

// ─── the transform ────────────────────────────────────────────────────────────

function createTransform(rootDir: string): NodeTransform {
  const ancestorStackByFile = new Map<string, ElementNode[]>()
  const elementKeyCountersByFile = new Map<string, Map<string, number>>()
  const pendingByFile = new Map<
    string,
    Array<{
      el: ElementNode
      elementKey: string
      candidateIds: string[]
      fallbackId: string
    }>
  >()

  return (node, context) => {
    const filename = context.filename ?? 'unknown'
    const file = relPath(filename, rootDir)

    // ── ROOT node: initialize pending, return exit hook ───────────────────
    // exit hook fires after ALL children in this file have been visited
    if (node.type === NodeTypes.ROOT) {
      pendingByFile.set(file, [])
      ancestorStackByFile.set(file, [])
      elementKeyCountersByFile.set(file, new Map())

      return () => {
        const pending = pendingByFile.get(file) ?? []
        if (!pending.length) return

        const usedIds = new Set<string>()
        const unresolved: typeof pending = []

        for (const entry of pending) {
          let testId: string
          const storedId = getStoredId(file, entry.elementKey)

          if (storedId) {
            testId = storedId
            usedIds.add(testId)
          } else {
            unresolved.push(entry)
            continue
          }

          applyResolvedTestId(entry.el, testId)
        }

        let remaining = unresolved
        const maxCandidates = Math.max(...remaining.map(entry => entry.candidateIds.length), 0)

        for (let level = 0; level < maxCandidates && remaining.length; level += 1) {
          const counts = new Map<string, number>()
          for (const entry of remaining) {
            const candidate = entry.candidateIds[level]
            if (!candidate || usedIds.has(candidate)) continue
            counts.set(candidate, (counts.get(candidate) ?? 0) + 1)
          }

          const nextRemaining: typeof remaining = []
          for (const entry of remaining) {
            const candidate = entry.candidateIds[level]
            if (candidate && !usedIds.has(candidate) && counts.get(candidate) === 1) {
              usedIds.add(candidate)
              storeId(file, entry.elementKey, candidate)

              applyResolvedTestId(entry.el, candidate)
            } else {
              nextRemaining.push(entry)
            }
          }

          remaining = nextRemaining
        }

        const fallbackCounts = new Map<string, number>()
        for (const entry of remaining) {
          fallbackCounts.set(entry.fallbackId, (fallbackCounts.get(entry.fallbackId) ?? 0) + 1)
        }

        const assignment = new Map<string, number>()
        for (const entry of remaining) {
          const baseId = entry.fallbackId
          const total = fallbackCounts.get(baseId) ?? 1
          let testId = baseId

          if (total > 1 || usedIds.has(baseId)) {
            let num = assignment.get(baseId) ?? 0
            do {
              num += 1
              testId = `${baseId}-${num}`
            } while (usedIds.has(testId))
            assignment.set(baseId, num)
          } else {
            while (usedIds.has(testId)) {
              const num = (assignment.get(baseId) ?? 0) + 1
              assignment.set(baseId, num)
              testId = `${baseId}-${num}`
            }
          }

          usedIds.add(testId)
          storeId(file, entry.elementKey, testId)

          applyResolvedTestId(entry.el, testId)
        }

        pendingByFile.delete(file)
        ancestorStackByFile.delete(file)
        elementKeyCountersByFile.delete(file)
      }
    }

    // ── skip all non-element nodes ────────────────────────────────────────
    if (node.type !== NodeTypes.ELEMENT) return
    const el = node as ElementNode
    const ancestorStack = ancestorStackByFile.get(file) ?? []
    const ancestors = [...ancestorStack]
    ancestorStack.push(el)

    const cleanup = () => {
      ancestorStack.pop()
    }

    if (!INTERACTIVE_TAGS.has(el.tag) && !isInteractiveByProps(el)) return cleanup

    // skip if data-testid already present (static or :bound)
    const exists = el.props.some(prop => {
      if (isAttributeNode(prop)) return prop.name === 'data-testid'
      if (isDirectiveNode(prop))
        return (
          prop.name === 'bind' && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === 'data-testid'
        )
      return false
    })
    if (exists) return cleanup

    const fileElementKeyCounters = elementKeyCountersByFile.get(file) ?? new Map<string, number>()
    elementKeyCountersByFile.set(file, fileElementKeyCounters)
    const baseElementKey = generateElementKey(el, ancestors, file)
    const occurrence = (fileElementKeyCounters.get(baseElementKey) ?? 0) + 1
    fileElementKeyCounters.set(baseElementKey, occurrence)
    const elementKey = occurrence === 1 ? baseElementKey : `${baseElementKey}:${occurrence}`
    const candidateIds = generateCandidateIds(el, ancestors, filename, file)
    const component = fileSlug(filename)
    const tag = normalizeTag(el.tag)
    const fallbackId = candidateIds[0] ?? `${component}__${tag}`

    // queue for processing in ROOT exit hook
    pendingByFile.get(file)?.push({ el, elementKey, candidateIds, fallbackId })
    return cleanup
  }
}

// ─── module entry ─────────────────────────────────────────────────────────────

export interface ModuleOptions {
  enabled: boolean
}

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: 'auto-test-ids',
    configKey: 'autoTestIds'
  },
  defaults: {
    // only active on dev builds — staging/prod are completely unaffected
    enabled: process.env.NODE_ENV === 'development'
  },
  setup(options, nuxt) {
    if (!options.enabled) return

    const rootDir = nuxt.options.rootDir
    loadMap(rootDir)
    loadAudit(rootDir)

    const transform = createTransform(rootDir)

    nuxt.hook('vite:extendConfig', config => {
      config.vue ??= {}
      config.vue.template ??= {}
      config.vue.template.compilerOptions ??= {}
      const existing = config.vue.template.compilerOptions.nodeTransforms ?? []
      config.vue.template.compilerOptions.nodeTransforms = [transform, ...existing]
    })

    // save after HMR changes
    nuxt.hook('vite:serverCreated', server => {
      server.watcher.on('change', () => {
        saveMap()
        saveAudit()
      })
    })

    // save after full build
    nuxt.hook('build:done', () => {
      saveMap()
      saveAudit()
    })
  }
})
