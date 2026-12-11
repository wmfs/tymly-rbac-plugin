class RemoveMembershipRule {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { membershipRules } = this.services
      const result = await membershipRules.removeRule(event)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'RemoveMembershipRule', cause: err })
    }
  }
}

module.exports = RemoveMembershipRule
