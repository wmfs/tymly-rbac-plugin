class AddMembershipRule {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { membershipRules } = this.services
      const result = await membershipRules.addRule(event)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'AddMembershipRule', cause: err })
    }
  }
}

module.exports = AddMembershipRule
