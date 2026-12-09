# IdP role and permission management

Seemplify Identity is the authorization authority for organization-scoped product access. Products may enforce resource relationships (for example, whether a person is a direct report), but they must not use a local role to restore a permission omitted or denied by the IdP matrix.

## Policy levels and precedence

Effective access is resolved in this order:

1. The IdP platform policy defines the permission catalogue and reusable global roles.
2. The organization may add grants or denies to a global role, or create an organization-only role.
3. Additional roles and direct grants or denies may be assigned to an organization member.
4. Product assignment (`appAccess`) removes products the member cannot enter.
5. A deny from any applicable organization role or member exception wins over every grant.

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

An app key with an empty array is an authoritative deny. A missing app key means the product was not assigned. During migration only, the absence of the entire versioned authorization object may use a legacy role fallback.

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
