/** Loaded into every program local-stack starts. Refuses any connection that leaves this computer. */
const net = require('node:net');
const local = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1', '0.0.0.0']);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function localOnly(...args) {
  // Node passes either (options), (port, host) or its own already-sorted [options, callback].
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = first && typeof first === 'object'
    ? (first.path ? null : first.host || 'localhost')
    : typeof first === 'number' && typeof args[1] === 'string' ? args[1] : null;
  if (host && !local.has(String(host).toLowerCase())) {
    const error = Object.assign(new Error(`Blocked: the local site does not connect to ${host}.`), { code: 'ELOCALONLY' });
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};
