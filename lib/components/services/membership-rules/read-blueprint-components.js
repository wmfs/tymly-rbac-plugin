// Reads the membership rule blueprint folders into plain lists.
//
//   membership-rules/<name>.json             { role, attribute, priority, match: { exact: [], prefix: [], regex: [] } }
//   membership-rule-attributes/<name>.json   { attribute, label, queueUnmatched, normalise: [{ pattern, with, flags }] }
//   membership-rule-values/<name>.json       { values: [] }   -> usable as {name} in regex rules
//
// Attribute names are whatever the identity provider plugin returns from userInfo.attributesFromUserId().
// Component keys arrive as <namespace>_<camelCaseFileName>.

const namespaceOf = key => key.split('_')[0]
const shortName = key => key.split('_').slice(1).join('_')
const qualify = (id, ns) => (id.includes('_') || id.startsWith('$') ? id : `${ns}_${id}`)
const entries = obj => Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b))

function readBlueprintComponents (components = {}) {
  const values = {}
  for (const [key, v] of entries(components.membershipRuleValues)) values[v.name || shortName(key)] = v.values || []

  const attributes = {}
  for (const [key, a] of entries(components.membershipRuleAttributes)) {
    if (!a.attribute) throw new Error(`membership-rule-attributes ${key} needs an "attribute"`)
    attributes[a.attribute] = {
      attribute: a.attribute,
      label: a.label || a.attribute,
      queueUnmatched: !!a.queueUnmatched,
      normalise: a.normalise || []
    }
  }

  const rules = []
  for (const [key, r] of entries(components.membershipRules)) {
    if (!r.role || !r.attribute) throw new Error(`Membership rule ${key} needs a "role" and an "attribute"`)
    const roleId = qualify(r.role, namespaceOf(key))
    for (const matchType of ['exact', 'prefix', 'regex']) {
      ((r.match || {})[matchType] || []).forEach((pattern, i) => rules.push({
        ruleId: `${key}:${matchType}:${i}`,
        attribute: r.attribute,
        matchType,
        pattern,
        roleId,
        priority: r.priority || 100
      }))
    }
  }

  return { values, attributes, rules }
} // readBlueprintComponents

module.exports = readBlueprintComponents
