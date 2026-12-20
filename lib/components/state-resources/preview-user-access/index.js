class PreviewUserAccess {
  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  async run (event, context) {
    try {
      const { membershipRules } = this.services
      const result = await membershipRules.preview(event)
      context.sendTaskSuccess(result || {})
    } catch (err) {
      context.sendTaskFailure({ error: 'PreviewUserAccess', cause: err })
    }
  }
}

module.exports = PreviewUserAccess
