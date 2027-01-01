# IdP role and permission management

Seemplify Identity is the authorization authority for organization-scoped product access. Products may enforce resource relationships (for example, whether a person is a direct report), but they must not use a local role to restore a permission omitted or denied by the IdP matrix.

## Policy levels and precedence

Effective access is resolved in this order:

1. The IdP platform policy defines the permission catalogue and reusable global roles.
2. The organization may add grants or denies to a global role, or create an organization-only role.
3. Additional roles and direct grants or denies may be assigned to an organization member.
4. Each product must be open to the person (see Schema v10). A product that is not open keeps none of its permissions.
5. A deny from any applicable organization role or member exception wins over every grant. For opening a product only, an exception set on the person is decided before their roles.

The canonical organization owner always retains `identity:access.manage`, `identity:roles.assign`, `identity:organization.delete`, and `identity:owner.transfer` so a bad override cannot permanently lock the organization. Organization administrators cannot grant permissions marked `delegable: false`; permissions whose scope is `platform` are non-delegable by default and are excluded from built-in organization roles.

## Administration surfaces

- `/admin/access-control` — IdP-wide product catalogue and global role templates. System administrators can inspect; super administrators can change the policy.
- `/organizations/:organizationId/access-control` — organization role overrides, custom roles, member assignments, direct exceptions, effective-access preview, and audit history.

Mutations are rate-limited, same-origin protected, audited, and revision checked. A stale editor receives HTTP `409` and must refresh before saving.
Audit history is returned only to platform administrators or organization roles with `identity:audit.read`; member-level assignments require member visibility or access-management authority.

## Signed OIDC contract

The current organization and every organization entry include:

```json
{
  "authorization": {
    "schemaVersion": 1,
    "policyRevision": 1,
    "organizationRevision": 1,
    "roleKeys": ["employee"],
    "roleNames": ["Employee"],
    "permissionsByApp": {
      "leave-management": ["request_leaves", "view_own_leaves"]
    },
    "permissionScopesByApp": {
      "leave-management": {
        "request_leaves": "self",
        "view_own_leaves": "self"
      }
    }
  }
}
```

The UserInfo root also exposes current-organization aliases: `authorization`, `roles`, `product_permissions`, `platform_roles`, and `platform_permissions`.

An app key with an empty array is an authoritative deny. From schema v10 every product key is always present, so a product that is not open to the person is an empty array. Older tokens may omit the key, which also means not assigned. During migration only, the absence of the entire versioned authorization object may use a legacy role fallback.

## Product adapter rule

Each product must:

- select only its own key in `permissionsByApp`;
- treat an empty permission array as authoritative;
- enforce the permission before applying team, department, direct-report, ownership, or other resource scope;
- keep system administration separate from organization authorization;
- reject product-local role or permission mutations for IdP-managed organizations;
- refresh its mirrored access on OIDC sign-in and honor `organizationRevision`.

The catalogue contract test verifies that every organization-managed Hub product has a matrix and that the permission constants enforced by product adapters are represented centrally.

Workspace projects only the `messaging`, `community`, and `automation-hub` matrices into its session. It mirrors the current organization matrix from the signed IdP roster so access-control webhooks can take effect without trusting a stale browser token. HTTP routes and Socket.IO room joins enforce exact product permissions before resource-level membership checks. The Angular shell hides unavailable navigation and routes direct access to a permission-specific recovery screen.

Experience Management stores the signed `experience-management` matrix against each mirrored space membership in SQLite and PostgreSQL runtime schema 34. Its API applies the matrix before journey capability and space-role checks, while the shell uses the same effective list for navigation and the Space settings denied state.

Attendance, Performance, Payroll, Leave, Recruiter, Approver, Seemplify Learning, and Frappe LMS consume only their assigned product matrix. Frappe LMS retains a coarse role projection for framework compatibility, but that projection is derived from the IdP matrix and is not an independent authorization source.

## Schema v10: opening an app is a permission

Every product except Identity has an `app.open` permission, called "Open", as the first permission in its matrix. Administrators switch it for a role or for one person, like any other permission. Recruiter has two: `app.open` for jobs, candidates and interviews, and `people_transitions.open` for People Transitions. Hiring requests belong to neither, so a manager can request a hire without opening Recruiter.

Whether a product opens for a person is decided in this order. The first one that applies wins:

1. "Open" denied to the person.
2. "Open" granted to the person.
3. Apps picked by hand for the person (`appAccess.mode` is `selected`).
4. "Open" denied to one of their roles in the organization.
5. "Open" granted by one of their roles.
6. A permission inside the product given on purpose, through a custom role, an organization override or the person.

A product opens only if the person also holds at least one permission inside it.

A role can keep permissions in a product it does not open. Employees keep recruiting permissions this way, so opening Recruiter for one employee is enough. These count only when the product is opened for that person, or an administrator opens it for a role that holds nothing inside it. They never count because another role opens the product, so an employee who is also an interviewer sees only their own interviews.

The signed `appAccess` claim is the result of these rules, so products that already honour it need no change. Identity also refuses to sign a person in to a Seemplify product that none of their organizations opens for them, and shows a page that says who to ask.

Default access:

| Role | Opens |
| --- | --- |
| Employee | Everyday apps for their own records, and People Transitions for their own tasks and documents. Not Recruiter or Experience Management |
| Managers and team leads | As employee, plus their team's records and hiring requests |
| Interviewer | As employee, plus Recruiter for the interviews assigned to them |
| Recruiter | As employee, plus all of Recruiter |
| HR manager, administrator, owner | As before |

v10 also removes organization-wide permissions that ordinary members held by default in Payroll, Approver, Seemplify Learning, Frappe LMS, Openwebui and Outline. Managers keep the team-scoped ones. Custom roles, organization overrides, member grants and denies are unchanged.

### Where to change it

`/organizations/:organizationId/access-control` opens on **App access**: a grid of roles and apps with a tick for each. For one person, use the member's exceptions on the same page.

### Rollout

1. No manual backup is needed. Identity saves a full copy of the old policy before it upgrades it (see Restoring the old policy).
2. Run the read-only report and settle each person it lists, by role or by a personal "Open":
   `IDP_MONGODB_URI=... node Identityprovider/scripts/report-app-access-changes.mjs --since-days 90`
   It lists people who opened an app in that period and would no longer be able to. It stops with an error if it finds no launch history.
3. Deploy Identity first, then Recruiter and Performance. Performance refuses sessions older than v10 and refreshes them, so it must not be deployed before Identity. Deploy Payroll and Approver at the same time as these; they now act on access changes.
4. The migration runs once, as for v7. It sends `organization.access_control.updated` (see the next section).
5. Check in a browser as an employee, a manager, an interviewer and an HR manager.

#### Restoring the old policy

A code rollback does not restore removed grants. Just before an upgrade, Identity copies the whole policy document to `aiinaccesscontrolpolicybackups`. If the copy cannot be saved, the policy is not changed and the next request tries again. Copies are never replaced. The `schema.migrated` audit event names its copy in `metadata.policyBackupId`. The copy is in the same database, so it does not protect against losing the database; the server backup does that.

To go back to the old policy:

1. Deploy the earlier Identity version first. The current version would upgrade a restored policy again on the next request.
2. Restore the copy with `mongosh "$IDP_MONGODB_URI"`. This discards role changes made after the upgrade:

```js
const copy = db.aiinaccesscontrolpolicybackups.findOne({ _id: '<policyBackupId>' })
const current = db.aiinaccesscontrolpolicies.findOne({ key: 'global' })
db.aiinaccesscontrolpolicies.replaceOne({ _id: current._id }, { ...copy.policy, revision: current.revision + 1 })
db.aiinaccounts.updateMany({}, { $inc: { authorizationRevision: 1 } })
```

People already signed in to a product keep its cached access until that product refreshes it.

To give back only a few permissions, leave the new version running, read them from the copy, and grant them on the access control page.

### When a change takes effect

The home page and new sign-ins follow a change at once. For people already inside a product:

| Product | What happens |
| --- | --- |
| Recruiter, Leave, Payroll, Approver | The affected sessions end. The next page asks Identity again |
| Performance | The next request reads current permissions; the person stays signed in |
| Time & Attendance | Reads current permissions on every request |
| Experience Management | Not told about changes. Someone already signed in keeps access until that session ends, 24 hours by default (`SESSION_HOURS`) |
| Learning, Workspace, Outline, Openwebui | Follow their own refresh; not covered by v10 |

## Schema v8: Time & Attendance member restrictions

v8 keeps Time & Attendance management out of the member-based built-in roles: `management.view`, `team.view`, `timesheets.approve`, `corrections.review`, `reports.view`, `policy.view`, `policy.manage` and `access.manage`.

- `employee`, `recruiter` and `interviewer` keep `employee.view` and `corrections.request`.
- `line_manager`, `team_lead` and `department_head` also keep the review permissions they already held: `management.view`, `team.view`, `timesheets.approve` and `corrections.review`. They lose `reports.view` and `policy.view`; the Time server already allowed only HR to read those.
- HR managers, admins, owners, custom roles, organization overrides, member grants and denies are unchanged.

The migration runs once, like v7: it raises the revision, invalidates cached claims, sends `organization.access_control.updated`, and writes a `schema.migrated` audit event with `metadata.timeMemberRestrictions`. Time & Attendance reads claims on every request, so no Time session needs clearing. Before rollout, back up the global policy as described for v7, and give anyone who needs organization-wide attendance reports the HR role or a deliberate grant.

## Schema v7: Leave member restrictions (rollout runbook)

Before v7, every member-based built-in role (`employee`, `recruiter`, `interviewer`, `line_manager`, `team_lead`, `department_head`) held every Leave permission. v7 removes `approve_leaves`, `approve_all_leaves`, `view_all_leaves`, `manage_leaves`, `manage_policies` and `view_analytics` from them. Managers keep the scoped `approve_leaves` through `managerGrants`; `hr_manager`, `organization_admin` and `organization_owner` keep every Leave permission. Leave `view_analytics` is not checked anywhere in Leave today; it is removed as defence in depth. Recruiter and LMS `view_analytics` are unchanged.

The migration runs once, in the first IdP request that loads the global policy after deploy (`getOrCreateGlobalAccessPolicy`). It removes only those ids from those locked roles. Custom roles, deny rows, other Leave ids, organization role overrides and member grants are kept. A manager role gets `approve_leaves` back only if it held it before. The trade-off: a deliberate *global* grant of one of the six ids to one of those locked roles is removed too, because it cannot be told apart from the old default. Organization overrides and member grants are the supported way to keep one.

The winning writer then:

1. bumps every account's `authorizationRevision` (retried 3 times; a final failure is logged at error level and recorded in the audit event as `claimsInvalidated: false`);
2. writes a global `AccessControlAuditEvent` with `actorType: system`, `action: schema.migrated`, and `metadata.leaveMemberRestrictions`, listing, per role, the removed ids and the previous Leave grant rows;
3. sends `organization.access_control.updated` (`source: global`, `action: schema.migrated`, no `appIds`) for every organization with an active member. Leave handles it by deleting every Leave session holding claims for that organization. A browser that relied on that session cookie must sign in again. A Leave tab that calls the API with the IdP access token keeps working, but Leave re-reads that token's claims from IdP userinfo on each request, and the claims bump in step 1 means they are the new, reduced ones. Without this step, cookie sessions would keep the old matrix for up to one day. This fan-out (one durable outbox record per organization) is started after the save and is not awaited, so the request that triggered the migration does not wait for it.

### Access-control webhook scope (all changes, not only v7)

`organization.access_control.updated` carries:

- `scope`: `member` with `subject` (the member's OIDC subject) when one member's roles or permissions changed; otherwise `organization`;
- `appIds`: the products whose permissions changed. It is omitted when the change can reach any product:
  - a global role is deleted (it is removed from members' assigned roles, and organization overrides of it stop applying, whatever products they granted);
  - a global role with source roles is created (organization overrides of the same key start applying to everyone it matches);
  - a role's source roles or active state change;
  - a member's assigned roles change;
  - an organization override that members hold, or an inactive one, is removed;
  - the schema migrates.

Leave acts only when `appIds` is missing or includes `leave-management` or `identity` (Leave HR authority reads Identity `members.manage`). It signs out only the subject for a member-scoped change and the whole organization otherwise. An event without these fields, from an older IdP, is handled organization-wide.

The schema check only upgrades (`<`), so a newer build never rewrites a policy back down. Builds before v7 still use `!==`: see Rollback.

### Before deploy

1. Back up the global policy document, for example `mongoexport --uri "$IDP_MONGODB_URI" --collection aiinaccesscontrolpolicies --query '{"key":"global"}' --out access-control-policy-global-pre-v7.json`. Keep the file with the other production backups, never in the repository.
2. Run the read-only report and warn the listed organizations, or give a named person a deliberate Leave member grant first:
   `IDP_MONGODB_URI=... LEAVE_MONGODB_URI=... node Identityprovider/scripts/report-leave-staff-administrators.mjs --since-days 365`
   It lists organizations where members who lose Leave administration made policy, leave-type, holiday or balance changes, with organizations that have no HR manager or admin first. It only reads.
3. Deploy **Leave before, or together with, the IdP**. Leave must already have the `organization.access_control.updated` handler when the IdP migrates; an older Leave only logs and receipts the event.

### After deploy

1. In the IdP access-control admin page, the newest global audit row is "Migrated the global permission policy from schema v6 to v7", with actor `system`.
2. Leave logs `Leave access-control change handled` with `target: organization` once per organization.
3. Check the migration fan-out was queued. It runs after the save and is not retried if the IdP process stops in between, because the stored schema is already v7. Read-only check: `mongosh "$IDP_MONGODB_URI" --eval 'db.webhookoutboxes.countDocuments({ event: "organization.access_control.updated", "payload.data.action": "schema.migrated" })'` should be **at least** the number of organizations with an active member: `mongosh "$IDP_MONGODB_URI" --eval 'db.aiinorganizations.countDocuments({ "members.status": "active" })'`. It can be higher, because a migration that actually removed grants again (for example after a rollback in which ids were re-granted) queues another set.
4. If that count is short, Leave was deployed after the IdP, or the webhook delivery failed, clear Leave sessions once by hand: `mongosh "$LEAVE_MONGODB_URI" --eval 'db.sessions.deleteMany({})'`. Cookie sessions must sign in to Leave again; token-based API calls keep working with fresh claims; no data is lost.
5. Run the authenticated browser pass. A staff user has no Leave Admin item and gets 403 from admin routes. A line manager still sees Approvals for their reports. An HR manager or admin keeps Admin and the full queue.

### Never run a pre-v7 IdP on the same database

Do not point a pre-v7 IdP build (a staging or blue/green instance, or a rollback) at the production identity database while v7 is live. Pre-v7 code rewrites `schemaVersion` from 7 to 6 and invalidates every account's claims on each policy load. v7 detects that nothing is left to remove and re-marks the policy v7 quietly (a warning in the IdP log: "re-marked v7 without side effects"), with no audit event, claims bump or Leave sign-out wave, but each pre-v7 load still costs every user a claims refresh.

### Rollback

A code rollback does not restore the removed grants, which is the safe direction. A pre-v7 build sees `7 !== 6`, rewrites `schemaVersion` to 6 and invalidates claims, but the roles stay restricted. Redeploying v7 re-marks the policy v7 without side effects if nothing changed. If one of the six ids was re-granted globally in between, it runs the full migration again and strips it, with its own audit event, claims bump and Leave sign-out wave. To restore the exact earlier rows, use `metadata.leaveMemberRestrictions.<role>.previousLeaveGrants` from the audit event, or the backup from step 1.
