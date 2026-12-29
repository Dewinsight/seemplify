const User = require('../models/User');

/** Adds the person's name to each audit event, so screens need not show an email address. */
async function withActorNames(events) {
  const rows = events.map((event) => (typeof event.toObject === 'function' ? event.toObject() : event));
  const ids = [...new Set(rows.map((event) => event.actorUser && String(event.actorUser)).filter(Boolean))];
  const people = ids.length ? await User.find({ _id: { $in: ids } }).select('profile').lean() : [];
  const names = new Map(people.map(({ _id, profile = {} }) => [String(_id), `${profile.firstName || ''} ${profile.lastName || ''}`.trim() || profile.displayName || '']));
  return rows.map((event) => ({ ...event, actorName: names.get(String(event.actorUser || '')) || undefined }));
}

module.exports = { withActorNames };
