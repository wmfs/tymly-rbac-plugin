class ListUnmatchedAttributeValues {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { membershipRules } = this.services
      const result = await membershipRules.listUnmatched().then(values => ({ values }))
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'ListUnmatchedAttributeValues', cause: err })
    }
  }
}

module.exports = ListUnmatchedAttributeValues
