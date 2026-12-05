'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const fs = require('node:fs');
const path = require('node:path');
const User = require('../models/User');
const Organization = require('../models/Organization');
const { IDENTITY_ORGANIZATION_ROLES, ORGANIZATION_MEMBERSHIP_ROLES } = require('../utils/organizationRoles');
const { recruiterOrganizationAuthorized } = require('../services/sharedAIUserSecurity');
const { deduplicateOrganizationMemberships } = require('../services/recruiterOrganizationSync');
const { appendInterviewSystemNote } = require('../utils/interviewSystemNotes');
const Interview = require('../models/Interview');

test('every Identity organization role validates in both Recruiter membership mirrors without role translation', () => {
  const identitySource = fs.readFileSync(path.join(__dirname, '../../../Identityprovider/src/models/Organization.js'), 'utf8');
  const identityRoles = identitySource.match(/enum: \[('owner'[^\]]+)\]/)[1].match(/'([^']+)'/g).map(s => s.slice(1, -1));
  assert.deepEqual(IDENTITY_ORGANIZATION_ROLES, identityRoles);
  for (const Model of [User, Organization]) {
    const membership = Model.schema.path(Model === User ? 'organizationMemberships' : 'members').schema;
    assert.deepEqual([...membership.path('role').enumValues].sort(), [...ORGANIZATION_MEMBERSHIP_ROLES].sort());
  }
  for (const role of [...ORGANIZATION_MEMBERSHIP_ROLES, 'super_admin']) {
    const user = new User({ email: 'validation@example.invalid', organizationMemberships: [{organization:new mongoose.Types.ObjectId(), role}] });
    const error = user.validateSync()?.errors['organizationMemberships.0.role'];
    assert.equal(Boolean(error), role === 'super_admin');
    assert.equal(user.organizationMemberships[0].role, role);
  }
});

test('staff preserves central denies, app restrictions and owner downgrade on the next OIDC sync', () => {
  const organization = new mongoose.Types.ObjectId();
  const user = new User({email:'staff@example.invalid',idpSubject:'test-staff',recruiterAppAccessSyncedAt:new Date(),
    recruiterAuthorizedOrganizations:[],organizationMemberships:[{organization,role:'staff',idpPermissions:[]}]});
  assert.equal(user.hasOrganizationPermission(organization,'manage_users'),false);
  assert.equal(user.hasOrganizationPermission(organization,'manage_jobs'),false);
  assert.equal(recruiterOrganizationAuthorized(user,organization),false);
  user.organizationMemberships[0].idpPermissions=['view_jobs'];
  assert.equal(user.hasOrganizationPermission(organization,'view_jobs'),true);
  assert.equal(user.hasOrganizationPermission(organization,'manage_settings'),false);
  user.organizationMemberships = deduplicateOrganizationMemberships([
    {organization,role:'owner',isActive:true},{organization,role:'staff',isActive:true}
  ],new Map([[String(organization),'staff']]));
  assert.equal(user.organizationMemberships.length,1);
  assert.equal(user.organizationMemberships[0].role,'staff');
});

test('system interview notes append to the actual Mongoose string path without losing author notes', () => {
  for (const existing of [undefined,'Author notes must survive.']) {
    const interview = new Interview({notes:existing});
    appendInterviewSystemNote(interview,'Status changed by existing scheduler.',new Date('2026-11-30T09:00:00Z'));
    assert.ok(interview.notes.includes('[System 2026-11-30T09:00:00.000Z] Status changed'));
    if (existing) assert.ok(interview.notes.startsWith(existing+'\n'));
    assert.equal(interview.validateSync()?.errors.notes,undefined);
  }
});
