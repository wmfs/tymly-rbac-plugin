/* eslint-env mocha */

const chai = require('chai')
chai.use(require('dirty-chai'))
const expect = chai.expect
const tymly = require('@wmfs/tymly')
const path = require('path')

const ENGINEER = 'exampleOrg_engineer'
const FINANCE = 'exampleOrg_financeOfficer'
const VIEW = 'expensesExample_viewExpenses'
const APPROVE = 'expensesExample_approveExpenses'
const VIEW_SM = 'expensesExample_viewExpense_1_0'
const APPROVE_SM = 'expensesExample_approveExpense_1_0'

describe('Membership rules', function () {
  this.timeout(process.env.TIMEOUT || 5000)

  let tymlyService, rbac, rbacAdmin, membershipRules, userInfo, statebox
  const can = (userId, sm) => rbac.checkAuthorization(userId, null, 'stateMachine', sm, 'create')
  const run = (userId, stateMachineName, input = {}) =>
    statebox.startExecution(input, stateMachineName, { sendResponse: 'COMPLETE', userId })

  describe('setup', () => {
    it('boot Tymly with an identity provider, an organisation blueprint and a feature blueprint', async () => {
      const services = await tymly.boot({
        pluginPaths: [
          path.resolve(__dirname, '../'),
          path.resolve(__dirname, './fixtures/plugins/test-plugin'),
          path.resolve(__dirname, './fixtures/plugins/example-identity-provider-plugin')
        ],
        blueprintPaths: [
          path.resolve(__dirname, './fixtures/blueprints/example-organisation-blueprint'),
          path.resolve(__dirname, './fixtures/blueprints/example-expenses-blueprint')
        ],
        config: {}
      })
      tymlyService = services.tymly
      rbac = services.rbac
      rbacAdmin = services.rbacAdmin
      membershipRules = services.membershipRules
      userInfo = services.userInfo
      statebox = services.statebox
    })

    it('includedIn puts capabilities into personas', async () => {
      const inclusions = await rbacAdmin.listRoleInclusions()
      expect(inclusions.map(i => `${i.roleId}>${i.includes}:${i.source}`)).to.include.members([
        `${FINANCE}>${APPROVE}:blueprint`,
        `${FINANCE}>${VIEW}:blueprint`,
        `${ENGINEER}>${VIEW}:blueprint`
      ])
    })
  })

  describe('attributes -> roles', () => {
    const cases = [
      [{ title: 'Engineer London' }, [ENGINEER]],
      [{ title: 'Senior Engineer Support Manchester' }, [ENGINEER]],
      [{ title: "'Accounts Payable Clerk" }, [FINANCE]],
      [{ title: 'Snr Finance Officer Temporary' }, [FINANCE]],
      [{ title: 'Office Manager', groups: ['all-staff', 'finance-team'] }, [FINANCE]],
      [{ title: 'Chief Pizza Officer' }, []],
      [{}, []]
    ]
    for (const [attributes, roles] of cases) {
      it(`${JSON.stringify(attributes)} -> ${JSON.stringify(roles)}`, () => {
        expect(membershipRules.resolve(attributes).roles).to.eql(roles)
      })
    }

    it('only queues unmatched values for attributes configured to (title, not groups)', () => {
      const { unmatched } = membershipRules.resolve({ title: 'Office Manager', groups: ['all-staff'] })
      expect(unmatched).to.eql([{ attribute: 'title', value: 'Office Manager' }])
    })
  })

  describe('roles -> capabilities -> state machines', () => {
    it("a user's roles include the persona and the capabilities it includes", async () => {
      expect(await rbac.listUserRoles('eng1')).to.include.members([ENGINEER, VIEW]).and.not.include(APPROVE)
    })

    it('engineer can view but not approve', async () => {
      expect(await can('eng1', VIEW_SM)).to.be.true()
      expect(await can('eng1', APPROVE_SM)).to.be.false()
    })

    it('finance officers, by title or by group, can do both', async () => {
      for (const u of ['fin1', 'fin2', 'grp1']) {
        expect(await can(u, VIEW_SM)).to.be.true()
        expect(await can(u, APPROVE_SM)).to.be.true()
      }
    })

    it('no match gives no extra access', async () => {
      expect(await can('new1', VIEW_SM)).to.be.false()
      expect(await can('blank1', VIEW_SM)).to.be.false()
    })
  })

  describe('service desk: unmatched values', () => {
    it('queues unmatched titles with a suggested role', async () => {
      await rbac.listUserRoles('eng2')
      const queue = await membershipRules.listUnmatched()
      const values = queue.map(q => q.value)
      expect(values).to.include.members(['Chief Pizza Officer', '(blank)', 'Engineer London Platform Team', 'Office Manager'])
      expect(values).to.not.include('all-staff')
      const queued = queue.find(q => q.value === 'Engineer London Platform Team')
      expect(queued.suggestion).to.include({ roleId: ENGINEER, basedOn: 'Engineer London' })
    })

    it('accepting the suggestion is one call, and access is immediate', async () => {
      const { cleared } = await membershipRules.addRule({ attribute: 'title', value: 'Engineer London Platform Team', roleId: ENGINEER })
      expect(cleared).to.eql(['Engineer London Platform Team'])
      expect(await can('eng2', VIEW_SM)).to.be.true()
    })

    it('a pattern can cover a family of values', async () => {
      const { ruleId } = await membershipRules.addRule({ attribute: 'title', matchType: 'prefix', pattern: 'Chief Pizza', roleId: FINANCE })
      expect(await can('new1', APPROVE_SM)).to.be.true()
      await membershipRules.removeRule({ ruleId })
      expect(await can('new1', APPROVE_SM)).to.be.false()
    })

    it('typos are rejected', async () => {
      let err
      try { await membershipRules.addRule({ attribute: 'title', value: 'Engineer', roleId: 'exampleOrg_enginer' }) } catch (e) { err = e }
      expect(err.message).to.match(/Unknown role/)
    })

    it('shipped rules can only be changed in the blueprint', async () => {
      let err
      try { await membershipRules.removeRule({ ruleId: 'exampleOrg_engineer:regex:0' }) } catch (e) { err = e }
      expect(err.message).to.match(/shipped in a blueprint/)
    })
  })

  describe('product owner: role inclusions', () => {
    it('excludes a shipped capability from a persona', async () => {
      await rbacAdmin.setRoleInclusion(ENGINEER, VIEW, false, 'Not needed by engineers')
      expect(await can('eng1', VIEW_SM)).to.be.false()
    })

    it('the decision survives a redeploy', async () => {
      await rbacAdmin.applyBlueprintDocs()
      await rbacAdmin.refreshRbacIndex()
      expect(await can('eng1', VIEW_SM)).to.be.false()
    })

    it('reset returns to the shipped default', async () => {
      await rbacAdmin.resetRoleInclusion(ENGINEER, VIEW)
      expect(await can('eng1', VIEW_SM)).to.be.true()
    })

    it('includes an extra capability', async () => {
      await rbacAdmin.setRoleInclusion(ENGINEER, APPROVE, true, 'Engineers approve their team')
      expect(await can('eng1', APPROVE_SM)).to.be.true()
      await rbacAdmin.resetRoleInclusion(ENGINEER, APPROVE)
      expect(await can('eng1', APPROVE_SM)).to.be.false()
    })
  })

  describe('profile changes', () => {
    it('access follows the attribute once cached roles expire', async () => {
      userInfo.setAttribute('eng1', 'title', 'Senior Finance Officer')
      rbac.resetCache() // stands in for the userMemberships TTL
      expect(await can('eng1', APPROVE_SM)).to.be.true()
    })
  })

  describe('temporary roles', () => {
    it('an active temporary role counts', async () => {
      await rbacAdmin.grantTemporaryRole('blank1', VIEW, 'Covering for finance', Date.now() + 3600000, 'desk1')
      expect(await can('blank1', VIEW_SM)).to.be.true()
    })

    it('an expired one does not', async () => {
      await rbacAdmin.grantTemporaryRole('blank1', VIEW, 'Covering for finance', Date.now() - 1000, 'desk1')
      rbac.resetCache()
      expect(await can('blank1', VIEW_SM)).to.be.false()
    })
  })

  describe('admin state machines are restricted', () => {
    it('set up a service desk user and a product owner', async () => {
      await rbacAdmin.ensureUserRoles('desk1', ['tymly_accessAdmin'])
      await rbacAdmin.ensureUserRoles('po1', ['tymly_accessPolicyAdmin'])
      rbac.resetCache()
    })

    it('service desk can preview a set of attributes', async () => {
      const exec = await run('desk1', 'tymly_previewUserAccess_1_0', { attributes: { title: 'Engineer Leeds' } })
      expect(exec.status).to.eql('SUCCEEDED')
      expect(exec.ctx.effectiveRoles).to.have.members([ENGINEER, VIEW])
    })

    it('service desk cannot change role inclusions', async () => {
      const exec = await run('desk1', 'tymly_setRoleInclusion_1_0', { roleId: ENGINEER, includes: APPROVE })
      expect(exec.status).to.eql('NOAUTH')
    })

    it('product owner can', async () => {
      const exec = await run('po1', 'tymly_setRoleInclusion_1_0', { roleId: ENGINEER, includes: APPROVE, included: true })
      expect(exec.status).to.eql('SUCCEEDED')
      expect(await can('eng2', APPROVE_SM)).to.be.true()
    })

    it('an engineer cannot use either', async () => {
      expect((await run('eng2', 'tymly_listUnmatchedAttributeValues_1_0')).status).to.eql('NOAUTH')
    })
  })

  describe('shutdown', () => {
    it('shutdown Tymly', async () => {
      await tymlyService.shutdown()
    })
  })
})
