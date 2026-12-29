/** A case-insensitive "contains" pattern from text someone typed. */
function searchPattern(value) {
  return new RegExp(String(value || '').trim().slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

module.exports = { searchPattern };
