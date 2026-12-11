// Any identity provider plugin can feed membership rules by implementing attributesFromUserId
const PROFILES = {
  eng1: { title: 'Engineer London' },
  eng2: { title: 'Engineer London Platform Team' },
  fin1: { title: "'Accounts Payable Clerk" }, // leading ' as some CSV exports produce
  fin2: { title: 'Snr Finance Officer Temporary' },
  grp1: { title: 'Office Manager', groups: ['all-staff', 'finance-team'] },
  new1: { title: 'Chief Pizza Officer' },
  blank1: {}
}

class UserInfo {
  boot () {
    this.profiles = JSON.parse(JSON.stringify(PROFILES))
  }

  async rolesFromUserId () { return [] }
  async emailFromUserId (userId) { return `${userId}@example.com` }
  async attributesFromUserId (userId) { return this.profiles[userId] || {} }

  setAttribute (userId, name, value) { // test helper: an HR change
    this.profiles[userId] = { ...this.profiles[userId], [name]: value }
  }
}

module.exports = {
  serviceClass: UserInfo,
  bootBefore: ['membershipRules', 'rbac']
}
