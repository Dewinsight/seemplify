/**
 * Replica-set suites only (`npm run test:rs`). They start a real MongoDB with
 * mongodb-memory-server, which downloads the server binary (~770 MB) on first
 * use, so the default `npm test` leaves them out (see "jest" in package.json).
 * MONGOMS_VERSION picks the binary; MONGOMS_SYSTEM_BINARY uses an installed one.
 */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*ReplicaSet.test.js'],
  testPathIgnorePatterns: ['/node_modules/'],
};
