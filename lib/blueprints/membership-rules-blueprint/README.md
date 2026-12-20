# Membership rules

Give users roles automatically from attributes on their identity provider profile, so nobody has to
assign roles to individual users.

```
identity provider plugin            tymly-rbac-plugin                        blueprints
userInfo.attributesFromUserId() ─▶  membership rules ─▶ roles ─▶ role inclusions ─▶ restrictions, search docs, showWhen
{ title, department, groups, … }    (any attribute)     (persona)  (persona includes capabilities)
```

This plugin knows nothing about any identity provider or attribute. Which attributes are exposed is up to the
identity provider plugin (e.g. `tymly-auth-auth0-plugin`); what they mean is up to the organisation's blueprint.

## Who does what

| Who | Does | How |
|---|---|---|
| Developer | Ships a feature's capability roles; restricts state machines to them; suggests default personas with `includedIn` | `template-roles/` in the feature blueprint |
| Organisation | Defines personas (template roles) and the rules that place people in them | `template-roles/`, `membership-rules/`, `membership-rule-attributes/`, `membership-rule-values/` in its blueprint |
| Product owner | Includes / excludes capabilities in personas | `tymly_setRoleInclusion_1_0` (role `tymly_accessPolicyAdmin`) |
| Service desk | Clears the unmatched-values queue (one call, with a suggestion); grants rare temporary roles | `tymly_listUnmatchedAttributeValues_1_0`, `tymly_addMembershipRule_1_0`, `tymly_grantTemporaryRole_1_0` (role `tymly_accessAdmin`) |

## Blueprint components

**Template roles** (existing component, one new optional field):

```jsonc
// feature blueprint: template-roles/approve-expenses.json (a capability)
{ "label": "Approve expenses", "includedIn": ["exampleOrg_financeOfficer"] }

// organisation blueprint: template-roles/finance-officer.json (a persona)
{ "label": "Finance officer", "roleMemberships": [] }
```

`includedIn` is the reverse of `roleMemberships`: the role is added to the listed roles. Both accept ids from
other namespaces (`otherNamespace_role`); ids without a namespace belong to the template role's own blueprint.

**Membership rules** (organisation blueprint):

```jsonc
// membership-rules/engineer.json
{ "role": "engineer", "attribute": "title", "priority": 100,
  "match": { "exact": [], "prefix": [], "regex": ["^(Senior )?Engineer(?: {office})?$"] } }

// membership-rule-attributes/title.json: how to clean values, and whether to queue unmatched ones
{ "attribute": "title", "label": "Job title", "queueUnmatched": true,
  "normalise": [{ "pattern": "\\s+Temporary$", "with": "" }] }

// membership-rule-values/office.json: usable as {office} in regex rules
{ "values": ["London", "Leeds"] }
```

- Each value of each attribute is matched by one rule: highest `priority` wins, runtime rules win ties.
  Multi-valued attributes (e.g. `groups`) can match one rule per value.
- No match gives no role (users still have `$authenticated`). With `queueUnmatched`, the value is queued for the
  service desk with a suggested role.

## Runtime and storage

- `rbac.listUserRoles()` = local memberships + identity provider group roles + membership rule roles, each expanded
  to the roles they include.
- `tymly.role_membership` gains `source` (`blueprint` / `admin`), `revoked`, `expiresAt`, `reason`, `grantedBy`:
  - shipped role-to-role memberships are reconciled on boot (removed from a blueprint = removed from the database);
  - admin rows (product owner decisions, temporary roles) are never overwritten.
- `userMemberships` cache expires (30 min default, `TYMLY_USER_MEMBERSHIPS_TTL_MS`), so profile changes take effect.

## Identity provider contract

A `userInfo` service may implement:

```js
async attributesFromUserId (userId) // -> { [attributeName]: string | string[] }
```

See `test/membership-rules-tests.js` and `test/fixtures/blueprints/example-*` for a working example.
