const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NYLAS_API_KEY ||= 'synthetic-local-calendar-key';
const User = require('../models/User');
const Account = require('../models/NylasAccount');
const nylas = require('../services/nylasV3Service');
const service = require('../services/grantVerificationService');

test('calendar verification uses its linked account and never falls back if that account is missing', async () => {
  const original = [User.findById, Account.findById, nylas.getGrantInfo];
  const user = { nylasGrantId:'synthetic-grant', nylasAccountId:'linked-account', nylasGrantStatus:'valid', async save() {} };
  const credentials = { apiKey:'synthetic-linked-key', region:'eu', clientId:'synthetic-client' };
  const calls = [];
  User.findById = async () => user;
  Account.findById = id => ({ select: async () => { assert.equal(id,'linked-account'); return credentials; } });
  nylas.getGrantInfo = async (id, account) => { calls.push({id,account}); return {status:'valid'}; };
  try {
    assert.equal((await service.verifyUserGrant('synthetic-user')).valid,true);
    assert.deepEqual(calls,[{id:'synthetic-grant',account:credentials}]);
    Account.findById = () => ({select:async()=>null});
    const missing = await service.verifyUserGrant('synthetic-user');
    assert.equal(missing.temporaryError,true); assert.equal(missing.requiresReauth,false);
    assert.equal(calls.length,1); assert.equal(user.nylasGrantStatus,'valid');
    delete user.nylasAccountId;
    assert.equal((await service.verifyUserGrant('synthetic-user')).valid,true);
    assert.equal(calls[1].account,null);
  } finally { [User.findById, Account.findById, nylas.getGrantInfo] = original; }
});

test('grant information uses the selected SDK without calling the default account', async () => {
  const original = nylas.getNylasInstance;
  const credentials = {apiKey:'synthetic-key',region:'eu'};
  nylas.getNylasInstance = account => {
    assert.equal(account,credentials);
    return {calendars:{list:async ({identifier})=>{assert.equal(identifier,'synthetic-grant');return {data:[]};}}};
  };
  try { assert.equal((await nylas.getGrantInfo('synthetic-grant',credentials)).valid,true); }
  finally { nylas.getNylasInstance=original; }
});

test('an authoritative SDK 404 marks only that missing grant for reconnection', async () => {
  const original = [User.findById, nylas.getGrantInfo];
  let saves = 0;
  const user = {nylasGrantId:'missing-grant',calendarConnected:true,async save(){saves++;}};
  User.findById = async () => user;
  nylas.getGrantInfo = async () => {throw Object.assign(new Error('Synthetic missing grant'),{statusCode:404});};
  try {
    const result = await service.verifyUserGrant('synthetic-user');
    assert.equal(result.requiresReauth,true); assert.equal(result.valid,false);
    assert.equal(user.calendarConnected,false); assert.equal(user.nylasGrantStatus,'invalid');
    assert.equal(saves,1);
  } finally { [User.findById, nylas.getGrantInfo] = original; }
});
