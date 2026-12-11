class ListAccessPolicy {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { membershipRules, rbacAdmin } = this.services
      const result = await Promise.all([rbacAdmin.listRoleInclusions(), membershipRules.listRules()]).then(([inclusions, rules]) => ({ inclusions, rules }))
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'ListAccessPolicy', cause: err })
    }
  }
}

module.exports = ListAccessPolicy
