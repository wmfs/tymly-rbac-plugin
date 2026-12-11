// Pure matching logic for membership rules: no storage, easy to unit test.

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function normalise (value, normalisers = []) {
  let s = String(value == null ? '' : value).trim()
  for (const { pattern, with: replacement = '', flags = '' } of normalisers) {
    s = s.replace(new RegExp(pattern, flags), replacement)
  }
  return s.replace(/\s+/g, ' ').trim()
} // normalise

// {name} in a regex expands to (?:value1|value2|...) from membership-rule-values/<name>.json
function expandValues (pattern, values) {
  return pattern.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name) => {
    if (!values[name]) throw new Error(`Unknown membership rule value list {${name}} in "${pattern}"`)
    return '(?:' + values[name].map(escapeRegex).join('|') + ')'
  })
} // expandValues

function compileRule (rule, values) {
  const p = rule.pattern
  let test
  switch (rule.matchType) {
    case 'exact': test = v => v.toLowerCase() === p.toLowerCase(); break
    case 'prefix': test = v => v.toLowerCase().startsWith(p.toLowerCase()); break
    case 'regex': {
      const rx = new RegExp(expandValues(p, values), 'i')
      test = v => rx.test(v)
      break
    }
    default: throw new Error(`Unknown matchType '${rule.matchType}' on membership rule ${rule.ruleId}`)
  }
  return { ...rule, test }
} // compileRule

// Highest priority first; on a tie, rules added at runtime (admin) beat shipped ones
function sortRules (rules) {
  const adminFirst = r => (r.source === 'admin' ? 0 : 1)
  return [...rules].sort((a, b) =>
    (b.priority || 0) - (a.priority || 0) || adminFirst(a) - adminFirst(b) || a.ruleId.localeCompare(b.ruleId))
} // sortRules

function firstMatch (value, rules) {
  return value ? (rules.find(r => r.test(value)) || null) : null
} // firstMatch

// Suggest a role for an unmatched value by dropping trailing words until a rule matches
// ("Engineer London Platform Team" -> "Engineer London")
function suggest (value, rules) {
  const words = value.split(' ')
  for (let n = words.length - 1; n > 0; n--) {
    const candidate = words.slice(0, n).join(' ')
    const rule = firstMatch(candidate, rules)
    if (rule) return { roleId: rule.roleId, basedOn: candidate, ruleId: rule.ruleId }
  }
  return null
} // suggest

module.exports = { normalise, expandValues, compileRule, sortRules, firstMatch, suggest }
