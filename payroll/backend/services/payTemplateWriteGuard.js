'use strict';

/**
 * Re-export, kept for one release. The PayTemplate write guard now lives in
 * models/PayTemplate.js and is installed when the model is defined, so every
 * importer of the model gets it. Import from the model in new code.
 */
module.exports = require('../models/PayTemplate').writeGuard;
