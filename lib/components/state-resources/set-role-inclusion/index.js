class SetRoleInclusion {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { rbacAdmin } = this.services
      const result = await rbacAdmin.setRoleInclusion(event.roleId, event.includes, event.included !== false, event.reason, context.userId)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'SetRoleInclusion', cause: err })
    }
  }
}

module.exports = SetRoleInclusion
