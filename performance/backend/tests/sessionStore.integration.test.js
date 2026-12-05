const mongoose = require('mongoose');
const MongoStore = require('connect-mongo');
const { MongoMemoryServer } = require('mongodb-memory-server');
const sessions = require('../services/sessionStore');

jest.setTimeout(120000);
test('production connect-mongo serialization supports refresh, counting and scoped revocation', async () => {
  const mongo = await MongoMemoryServer.create();
  const store = MongoStore.create({mongoUrl:mongo.getUri(),collectionName:'sessions'});
  const set = (id,value)=>new Promise((resolve,reject)=>store.set(id,value,error=>error?reject(error):resolve()));
  const get = id=>new Promise((resolve,reject)=>store.get(id,(error,value)=>error?reject(error):resolve(value)));
  try {
    sessions.initSessionStore(store);
    for (const [id,sub] of [['first','subject.+1'],['second','subject.+1'],['other','subjectAA1']]) {
      await set(id,{cookie:{maxAge:60000},user:{sub},keep:'original'});
    }
    expect(await sessions.getUserSessionCount('subject.+1')).toBe(2);
    expect(await sessions.updateUserOrgClaims('subject.+1',{id:'organization-one'})).toBe(2);
    expect(await get('first')).toMatchObject({claimsNeedRefresh:true,keep:'original',pendingOrgUpdate:{id:'organization-one'}});
    expect((await get('other')).claimsNeedRefresh).toBeUndefined();
    expect(await sessions.invalidateUserSessions('subject.+1')).toBe(2);
    expect(await get('first')).toBeNull();
    expect(await get('other')).toMatchObject({keep:'original'});
  } finally { await store.close(); await mongo.stop(); }
});
