function makeTemplateRoleDoc (docId, docSource) {
  return {
    roleId: docId,
    label: docSource.label,
    description: docSource.description
  }
} // makeTemplateRoleDoc

function makePermissionDoc (docId, docSource) {
  return {
    stateMachineName: docSource.stateMachineName,
    roleId: docSource.roleId,
    allows: docSource.allows
  }
} // makePermissionDoc

function makeRoleMembershipDoc (docId, docSource) {
  return {
    roleId: docSource.templateRoleId,
    memberType: 'role',
    memberId: docSource.roleMemberId,
    source: 'blueprint'
  }
} // makeRoleMembershipDoc

// Role ids without a namespace belong to the template role's own blueprint
function qualify (roleId, namespace) {
  return roleId.includes('_') || roleId.startsWith('$') ? roleId : namespace + '_' + roleId
} // qualify

function gatherRoleTemplates (templateRoles, roleModel, roleMembershipModel, permissionModel) {
  // Grab role-templates, default role-memberships and default role-grants
  // ---------------------------------------------------------------------

  const docTasks = []

  if (!templateRoles) {
    return docTasks
  }

  for (const [templateRoleId, templateRole] of Object.entries(templateRoles)) {
    docTasks.push({
      domain: 'templateRole',
      docId: templateRoleId,
      docSource: templateRole,
      dao: roleModel,
      docMaker: makeTemplateRoleDoc
    })

    for (const grant of (templateRole.grants || [])) {
      grant.roleId = templateRoleId
      docTasks.push({
        domain: 'roleGrant',
        docId: templateRoleId + '_' + grant.stateMachineName,
        docSource: grant,
        dao: permissionModel,
        docMaker: makePermissionDoc
      })
    }

    for (const roleMemberId of (templateRole.roleMemberships || [])) {
      docTasks.push({
        domain: 'roleMembership',
        docId: templateRoleId + '_' + roleMemberId,
        docSource: {
          templateRoleId,
          roleMemberId: qualify(roleMemberId, templateRole.namespace)
        },
        dao: roleMembershipModel,
        docMaker: makeRoleMembershipDoc
      })
    }

    // includedIn: this role (typically a capability shipped by a feature blueprint)
    // is included in other roles (typically personas defined by the organisation)
    for (const parentRoleId of (templateRole.includedIn || [])) {
      const parent = qualify(parentRoleId, templateRole.namespace)
      docTasks.push({
        domain: 'roleMembership',
        docId: parent + '_' + templateRoleId,
        docSource: {
          templateRoleId: parent,
          roleMemberId: templateRoleId
        },
        dao: roleMembershipModel,
        docMaker: makeRoleMembershipDoc
      })
    }
  }

  return docTasks
} // gatherRoleTemplates

function gatherStateMachineRestrictions (stateMachines, permissionModel) {
  // Grab restrictions from state machines
  // -------------------------------------

  const docTasks = []

  if (!stateMachines) {
    return docTasks
  }

  for (const [name, stateMachine] of Object.entries(stateMachines)) {
    for (const restriction of (stateMachine.restrictions || [])) {
      restriction.stateMachineName = name
      docTasks.push({
        domain: 'stateMachineRestriction',
        docId: name + '_' + restriction.roleId,
        docSource: restriction,
        dao: permissionModel,
        docMaker: makePermissionDoc
      })
    }
  }

  return docTasks
} // gatherStateMachineRestrictions

const UPSERT_CONCURRENCY = 10

const KEY_FIELDS = {
  templateRole: ['roleId'],
  roleGrant: ['roleId', 'stateMachineName'],
  stateMachineRestriction: ['roleId', 'stateMachineName'],
  roleMembership: ['roleId', 'memberType', 'memberId']
}

function keyOf (doc, keyFields) {
  return JSON.stringify(keyFields.map(f => doc[f]))
} // keyOf

function normalise (value) {
  return value === undefined || value === null ? null : value
} // normalise

function isUnchanged (doc, existing) {
  if (!existing) return false
  return Object.keys(doc).every(field =>
    JSON.stringify(normalise(doc[field])) === JSON.stringify(normalise(existing[field]))
  )
} // isUnchanged

async function runWithConcurrency (items, limit, fn) {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]
      await fn(item)
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker)
  await Promise.all(workers)
} // runWithConcurrency

module.exports = async function applyBlueprintDocs (
  blueprintDocs,
  blueprintComponents,
  roleModel,
  roleMembershipModel,
  permissionModel) {
  const roleTemplateTasks = gatherRoleTemplates(
    blueprintComponents.templateRoles,
    roleModel,
    roleMembershipModel,
    permissionModel
  )

  const restrictionTasks = gatherStateMachineRestrictions(
    blueprintComponents.stateMachines,
    permissionModel
  )

  const docTasks = [...roleTemplateTasks, ...restrictionTasks]

  // Group docs by model, de-duplicating on primary key. Later docs win,
  // matching the old one-at-a-time behaviour where the last upsert stuck.
  const docsByModel = new Map()
  for (const task of docTasks) {
    const keyFields = KEY_FIELDS[task.domain]
    const doc = task.docMaker(task.docId, task.docSource)
    if (!docsByModel.has(task.dao)) {
      docsByModel.set(task.dao, { keyFields, docs: new Map() })
    }
    const entry = docsByModel.get(task.dao)
    const key = keyOf(doc, keyFields)
    entry.docs.delete(key) // keep insertion order = last write
    entry.docs.set(key, doc)
  }

  for (const [dao, { keyFields, docs }] of docsByModel) {
    // One read per table instead of one write per doc - on a normal boot
    // almost everything is already in place, so very little needs writing.
    const existingRows = await dao.find({})
    const existing = new Map(existingRows.map(row => [keyOf(row, keyFields), row]))

    const isMembership = dao === roleMembershipModel

    const changed = [...docs.entries()]
      // A product owner's decision (source: admin) on a shipped membership always wins
      .filter(([key]) => !(isMembership && existing.get(key) && existing.get(key).source === 'admin'))
      .filter(([key, doc]) => !isUnchanged(doc, existing.get(key)))
      .map(([, doc]) => doc)

    await runWithConcurrency(changed, UPSERT_CONCURRENCY, doc => dao.upsert(doc, {}))

    if (isMembership) {
      // Reconcile: role-to-role memberships that came from blueprints but are no longer shipped are removed
      const stale = existingRows.filter(row =>
        row.memberType === 'role' && row.source === 'blueprint' && !docs.has(keyOf(row, keyFields))
      )
      for (const row of stale) {
        await dao.destroyById([row.roleId, row.memberType, row.memberId])
      }
    }
  }
}
