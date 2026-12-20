class ResetRoleInclusion {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { rbacAdmin } = this.services
      const result = await rbacAdmin.resetRoleInclusion(event.roleId, event.includes)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'ResetRoleInclusion', cause: err })
    }
  }
}

module.exports = ResetRoleInclusion
