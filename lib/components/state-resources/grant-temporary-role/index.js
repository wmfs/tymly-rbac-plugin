class GrantTemporaryRole {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { rbacAdmin } = this.services
      const result = await rbacAdmin.grantTemporaryRole(event.userId, event.roleId, event.reason, event.expiresAt, context.userId)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'GrantTemporaryRole', cause: err })
    }
  }
}

module.exports = GrantTemporaryRole
