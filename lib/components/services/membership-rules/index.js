const { normalise, compileRule, sortRules, firstMatch, suggest } = require('./matching')
const readBlueprintComponents = require('./read-blueprint-components')

const BLUEPRINT = 'blueprint'
const ADMIN = 'admin'
const BLANK = '(blank)'

/**
 * Membership rules: give users roles automatically from attributes on their identity provider profile.
 *
 *   userInfo.attributesFromUserId(userId)  ->  membership rules  ->  role ids
 *
 * Identity provider agnostic: any plugin that registers a `userInfo` service with
 * `attributesFromUserId(userId)` (returning e.g. { title: '...', groups: [...] }) can feed it.
 * Which attributes matter, and what they map to, is decided by blueprints, not by this plugin.
 */
class MembershipRulesService {
  async boot (options) {
    this.services = options.bootedServices // userInfo, rbac, rbacAdmin are read lazily: they may boot after us
    this.logger = options.bootedServices.logger.child('service:membershipRules')
    const models = options.bootedServices.storage.models
    this.ruleModel = models.tymly_membershipRule
    this.unmatchedModel = models.tymly_unmatchedAttributeValue

    this.blueprint = readBlueprintComponents(options.blueprintComponents)
    const { rules, attributes } = this.blueprint
    options.messages.info(`Membership rules: ${rules.length} rules over ${new Set(rules.map(r => r.attribute)).size} attributes`)

    // Typos are the cause of many access problems: flag rules naming roles no blueprint defines
    const knownRoles = new Set(Object.keys(options.blueprintComponents.templateRoles || {}))
    for (const r of rules) {
      if (!knownRoles.has(r.roleId) && !r.roleId.startsWith('$')) {
        options.messages.warning(`Membership rule ${r.ruleId} gives role '${r.roleId}', which no template role defines`)
      }
    }
    for (const r of rules) {
      if (!attributes[r.attribute]) this.blueprint.attributes[r.attribute] = { attribute: r.attribute, label: r.attribute, queueUnmatched: false, normalise: [] }
    }

    await this.reconcile()
    await this.refresh()
  } // boot

  // Blueprint rules follow the code; rules added at runtime (admin) are left alone
  async reconcile () {
    const wanted = this.blueprint.rules.map(r => ({ ...r, source: BLUEPRINT, enabled: true }))
    const wantedIds = new Set(wanted.map(r => r.ruleId))
    for (const row of wanted) await this.ruleModel.upsert(row, {})
    for (const row of await this.ruleModel.find({})) {
      if (row.source === BLUEPRINT && !wantedIds.has(row.ruleId)) await this.ruleModel.destroyById(row.ruleId)
    }
  } // reconcile

  async refresh () {
    const rows = (await this.ruleModel.find({})).filter(r => r.enabled !== false)
    this.rulesByAttribute = new Map()
    for (const rule of sortRules(rows)) {
      if (!this.rulesByAttribute.has(rule.attribute)) this.rulesByAttribute.set(rule.attribute, [])
      this.rulesByAttribute.get(rule.attribute).push(compileRule(rule, this.blueprint.values))
    }
    if (this.services.rbac) this.services.rbac.resetCache()
  } // refresh

  attribute (name) {
    return this.blueprint.attributes[name] || { attribute: name, label: name, queueUnmatched: false, normalise: [] }
  }

  normalise (attribute, value) {
    return normalise(value, this.attribute(attribute).normalise)
  }

  /// ////////////////////////////////////////////////////////////
  // Resolution

  // Each value of each attribute is matched by at most one rule (highest priority wins)
  resolve (attributes = {}) {
    const matches = []
    const unmatched = []
    for (const [name, rules] of this.rulesByAttribute) {
      const def = this.attribute(name)
      const raw = attributes[name]
      const values = (Array.isArray(raw) ? raw : [raw]).filter(v => v != null && String(v).trim() !== '')
      if (!values.length) {
        if (def.queueUnmatched) unmatched.push({ attribute: name, value: BLANK })
        continue
      }
      for (const value of values) {
        const normalised = this.normalise(name, value)
        const rule = firstMatch(normalised, rules)
        if (rule) matches.push({ attribute: name, value, normalised, ruleId: rule.ruleId, roleId: rule.roleId })
        else if (def.queueUnmatched) unmatched.push({ attribute: name, value: normalised })
      }
    }
    return { roles: [...new Set(matches.map(m => m.roleId))], matches, unmatched }
  } // resolve

  async attributesFor (userId) {
    const userInfo = this.services.userInfo
    if (!userInfo || typeof userInfo.attributesFromUserId !== 'function') return null
    try {
      return await userInfo.attributesFromUserId(userId)
    } catch (err) {
      this.logger.warn(`Could not read attributes for ${userId}: ${err.message}`)
      return null
    }
  } // attributesFor

  // Called by the RBAC service when a user's roles aren't cached
  async rolesForUser (userId) {
    if (!userId || !this.rulesByAttribute.size) return []
    const attributes = await this.attributesFor(userId)
    if (!attributes) return []
    const { roles, unmatched } = this.resolve(attributes)
    for (const u of unmatched) await this.recordUnmatched(u.attribute, u.value, userId)
    return roles
  } // rolesForUser

  async recordUnmatched (attribute, value, userId) {
    const now = new Date().toISOString()
    const existing = await this.unmatchedModel.findById([attribute, value])
    await this.unmatchedModel.upsert({
      attribute,
      value,
      timesSeen: (existing ? existing.timesSeen : 0) + 1,
      lastUserId: userId,
      firstSeen: existing ? existing.firstSeen : now,
      lastSeen: now
    }, {})
  } // recordUnmatched

  /// ////////////////////////////////////////////////////////////
  // Service desk

  listRules () {
    return [...this.rulesByAttribute.values()].flat().map(({ test, ...rule }) => rule)
  } // listRules

  async listUnmatched () {
    const rows = await this.unmatchedModel.find({})
    return rows
      .map(row => ({
        ...row,
        attributeLabel: this.attribute(row.attribute).label,
        suggestion: row.value === BLANK ? null : suggest(row.value, this.rulesByAttribute.get(row.attribute) || [])
      }))
      .sort((a, b) => b.timesSeen - a.timesSeen)
  } // listUnmatched

  async addRule ({ attribute, roleId, matchType = 'exact', value, pattern, priority }) {
    if (!attribute || !roleId) throw new Error('addRule needs an attribute and a roleId')
    if (this.services.rbacAdmin) await this.services.rbacAdmin.assertRolesExist([roleId])
    const p = matchType === 'exact' ? this.normalise(attribute, value) : pattern
    if (!p) throw new Error('addRule needs a value (exact) or a pattern (prefix / regex)')

    const ruleId = `admin:${attribute}:${matchType}:${p}`
    compileRule({ ruleId, matchType, pattern: p }, this.blueprint.values) // validate before saving
    await this.ruleModel.upsert({
      ruleId,
      attribute,
      matchType,
      pattern: p,
      roleId,
      priority: priority || (matchType === 'exact' ? 1000 : 500),
      source: ADMIN,
      enabled: true
    }, {})
    await this.refresh()

    // Clear every queued value the new rule now covers
    const cleared = []
    const rules = this.rulesByAttribute.get(attribute) || []
    for (const row of await this.unmatchedModel.find({ where: { attribute: { equals: attribute } } })) {
      if (firstMatch(row.value, rules)) {
        await this.unmatchedModel.destroyById([row.attribute, row.value])
        cleared.push(row.value)
      }
    }
    return { ruleId, cleared }
  } // addRule

  async removeRule ({ ruleId }) {
    const rule = await this.ruleModel.findById(ruleId)
    if (!rule) throw new Error(`Unknown membership rule '${ruleId}'`)
    if (rule.source !== ADMIN) throw new Error(`Membership rule '${ruleId}' is shipped in a blueprint; change it there`)
    await this.ruleModel.destroyById(ruleId)
    await this.refresh()
  } // removeRule

  async preview ({ userId, attributes }) {
    const attrs = attributes || (userId ? await this.attributesFor(userId) : null) || {}
    const result = this.resolve(attrs)
    const rbac = this.services.rbac
    const effectiveRoles = rbac ? [...new Set(rbac.expand(result.roles))].filter(r => r !== '$everyone') : result.roles
    return { userId: userId || null, attributes: attrs, ...result, effectiveRoles }
  } // preview
} // MembershipRulesService

module.exports = {
  serviceClass: MembershipRulesService,
  bootAfter: ['storage', 'caches'],
  bootBefore: ['rbac']
}
