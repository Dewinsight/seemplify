const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const cors = require('cors');
const cookieParser = require('cookie-parser');
require('dotenv').config();

// Initialize Models FIRST
require('./models/PayrollProfile');
require('./models/PayrollSequence');
require('./models/PayrollRun');
require('./models/PayrollCycle');
require('./models/PayrollApprovalPolicy');
require('./models/PayrollAccountingContact');
require('./models/PayrollArtifact');
require('./models/PayrollDelivery');
require('./models/Payslip');
require('./models/CompensationRequest');
require('./models/CompensationApprovalPolicy');
require('./models/BankAccountChangeRequest');
require('./models/SalaryGrade');
require('./models/ExchangeRate');
require('./models/CurrencySyncSettings');
require('./models/OrganizationCurrencyPolicy');
require('./models/TaxJurisdictionConfig');
require('./models/TimeAttendanceImport');
require('./models/PayrollEmployerEntity');
require('./models/AutomationRequestNonce');
require('./models/AutomationEventOutbox');
const PayrollRun = require('./models/PayrollRun');
const PayrollCycle = require('./models/PayrollCycle');
const PayrollApprovalPolicy = require('./models/PayrollApprovalPolicy');
const PaySetupChange = require('./models/PaySetupChange');
const PayrollAccountingContact = require('./models/PayrollAccountingContact');
const PayrollArtifact = require('./models/PayrollArtifact');
const PayrollDelivery = require('./models/PayrollDelivery');
const BankAccountChangeRequest = require('./models/BankAccountChangeRequest');
const Payslip = require('./models/Payslip');
const PayrollSequence = require('./models/PayrollSequence');
const CompensationApprovalPolicy = require('./models/CompensationApprovalPolicy');
const CompensationRequest = require('./models/CompensationRequest');
const ExchangeRate = require('./models/ExchangeRate');
const { consolidateExactInstantDuplicates } = require('./services/ExchangeRateIndexMigrationService');
const {
  markExchangeRatesReady,
  markExchangeRatesBlocked,
  getExchangeRateRuntimeState,
} = require('./services/ExchangeRateRuntimeState');

// Now we can safely import services that depend on models
const MonthlyPayrollScheduler = require('./jobs/MonthlyPayrollScheduler');
const ExchangeRateScheduler = require('./jobs/ExchangeRateScheduler');
const taxJurisdictionService = require('./services/TaxJurisdictionService');
const payrollEmployerEntityService = require('./services/PayrollEmployerEntityService');
const { applyDue } = require('./services/salaryRevisionService');
const payrollSequenceMigrationService = require('./services/PayrollSequenceMigrationService');
const { getPayrollLeaveSigningReadiness } = require('./services/PayrollLeaveRequestSigner');

// Import webhook routes and claims middleware
const webhooksRouter = require('./routes/webhooks');
const { claimsRefreshMiddleware } = require('./middleware/claimsRefresh');
const sessionStoreService = require('./services/sessionStore');
const { getAllowedOrigins, isAllowedOrigin } = require('./config/allowedOrigins');
const { getSessionCookieOptions } = require('./config/sessionCookie');
const { createCsrfOriginGuard } = require('./middleware/csrfOriginGuard');

const app = express();

// One allowlist for CORS and the CSRF origin check (config/allowedOrigins.js).
const allowedOrigins = getAllowedOrigins();

// Middleware
app.use(cors({
  origin: function (origin, callback) {
    // No Origin: a same-origin request or a server-to-server client. CORS
    // headers only matter to browsers, which send Origin cross-origin.
    if (!origin) return callback(null, true);
    // An origin off the list gets no CORS headers, so the browser keeps the
    // response from the page (and refuses a credentialed preflight).
    return callback(null, isAllowedOrigin(origin, allowedOrigins));
  },
  credentials: true,
  // Pay setup CSV downloads: the file name, and whether the file was capped.
  exposedHeaders: ['Content-Disposition', 'X-Pay-Setup-Rows-Capped', 'X-Export-Id', 'X-File-Sha256', 'X-Run-Revision'],
}));
// Preserve the exact webhook bytes for the IdP V2 delivery signature.
app.use(express.json({
  verify: (req, _res, buffer) => {
    if (req.originalUrl?.startsWith('/api/webhooks/idp')) {
      req.rawBody = Buffer.from(buffer);
    }
  },
}));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
// CSRF (CodeQL #3136): a write that rides on the session cookie must come from
// an allowed origin. Webhooks, the signed integrations and bearer-only callers
// are exempt; see middleware/csrfOriginGuard.js for the full decision table.
app.use('/api', createCsrfOriginGuard({ allowedOrigins }));

// Trust Hostinger Traefik
app.set('trust proxy', 1);

// Before the session store, claims refresh and RBAC, which also read MongoDB:
// a pay template write answers in time even when the database stops answering.
// Employee pay setup writes (phase 3: assignment, import) use the same deadline.
// Pay template runs (phase 4: create, calculate, submit, approve, reject) too.
// The legacy -> Pay Templates migration and the engine switch (phase 6) too.
const PAY_TEMPLATE_WRITE_PATHS = ['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs', '/api/payroll/engine'];
app.use(PAY_TEMPLATE_WRITE_PATHS, require('./middleware/payTemplateWriteDeadline'));

const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/payroll-management';
const payrollSessionStore = MongoStore.create({
  mongoUrl: mongoUri,
  collectionName: 'sessions',
  ttl: 24 * 60 * 60,
});
sessionStoreService.initSessionStore(payrollSessionStore);

// Session Config
app.use(session({
  secret: process.env.SESSION_SECRET || 'payroll-secret',
  resave: false,
  saveUninitialized: false,
  store: payrollSessionStore,
  // httpOnly, Secure in production, SameSite=Lax, host-only, 24 hours.
  cookie: getSessionCookieOptions(),
}));
// A pay template write that timed out (503) answers without waiting on the
// session store, which may be the part of the database that stopped answering.
app.use(PAY_TEMPLATE_WRITE_PATHS, require('./middleware/payTemplateWriteDeadline').skipSessionWhenLate);

// Claims refresh middleware (handles stale claims from webhooks)
app.use('/api', claimsRefreshMiddleware);

let serviceReady = false;
let startupError = null;

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/payroll/employer-entities', require('./routes/employer-entities'));
app.use('/api/payroll/pay-templates', require('./routes/payTemplates'));
app.use('/api/payroll/pay-setup', require('./routes/paySetup'));
app.use('/api/payroll/pay-runs', require('./routes/payRuns'));
app.use('/api/payroll/pay-reports', require('./routes/payReports'));
app.use('/api/payroll/engine', require('./routes/payrollEngine'));
app.use('/api/payroll', require('./routes/payrollCycles'));
app.use('/api/payroll', require('./routes/payroll'));
app.use('/api/compensation', require('./routes/compensation'));
app.use('/api/payroll/banking', require('./routes/banking'));
app.use('/api/payroll/dependents', require('./routes/dependents'));
app.use('/api/payroll/reports', require('./routes/reports'));
app.use('/api/payroll/salary-grades', require('./routes/salary-grades'));
app.use('/api/payroll/currencies', require('./routes/currencies'));
app.use('/api/currencies', require('./routes/currencies'));
app.use('/api/payroll/tax', require('./routes/tax'));
app.use('/api/webhooks', webhooksRouter);
app.use('/api/presence', require('./routes/presenceReporter'));
app.use('/api/integrations/v1/time-attendance', require('./routes/timeAttendanceIntegration'));
app.use('/api/integrations/v1/people-transitions', require('./routes/peopleTransitionsIntegration'));
app.use('/api/automation/actions', (_req, res) => res.status(410).json({ code: 'AUTOMATIONS_REMOVED' }));

// Health Check
app.get('/health', (req, res) => {
  const ready = serviceReady && mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'starting',
    service: 'payroll-management',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'unavailable',
    integrations: {
      leaveSigning: getPayrollLeaveSigningReadiness(),
      exchangeRates: getExchangeRateRuntimeState(),
    },
    error: startupError ? startupError.message : undefined,
  });
});

const PORT = process.env.PORT || 5006;

async function migratePayrollIndexes() {
  await Promise.all([
    PayrollCycle.createIndexes(),
    PayrollApprovalPolicy.createIndexes(),
    PayrollAccountingContact.createIndexes(),
    PayrollArtifact.createIndexes(),
    PayrollDelivery.createIndexes(),
    BankAccountChangeRequest.createIndexes(),
    CompensationApprovalPolicy.createIndexes(),
    CompensationRequest.createIndexes(),
  ]);
  const migrations = [
    { model: PayrollRun, legacy: 'runNumber_1', compound: { organizationId: 1, runNumber: 1 }, name: 'organizationId_1_runNumber_1' },
    { model: Payslip, legacy: 'payslipNumber_1', compound: { organizationId: 1, payslipNumber: 1 }, name: 'organizationId_1_payslipNumber_1' },
  ];

  for (const migration of migrations) {
    await migration.model.createCollection();
    const indexes = await migration.model.collection.indexes();
    const legacy = indexes.find((index) => index.name === migration.legacy && index.unique);
    if (legacy) await migration.model.collection.dropIndex(migration.legacy);
    await migration.model.collection.createIndex(migration.compound, { unique: true, name: migration.name });
  }
  const runIndexes = await PayrollRun.collection.indexes();
  if (runIndexes.some((index) => index.name === 'organizationId_1_activePeriodKey_1')) {
    await PayrollRun.collection.dropIndex('organizationId_1_activePeriodKey_1');
  }
  const targetRunIndexName = 'organizationId_1_employerEntityId_1_activePeriodKey_1';
  const targetRunIndex = runIndexes.find((index) => index.name === targetRunIndexName);
  const hasExpectedPartialFilter = targetRunIndex?.unique === true
    && targetRunIndex?.partialFilterExpression?.employerEntityId?.$type === 'objectId'
    && targetRunIndex?.partialFilterExpression?.activePeriodKey?.$type === 'string';
  if (targetRunIndex && !hasExpectedPartialFilter) {
    await PayrollRun.collection.dropIndex(targetRunIndexName);
  }
  await PayrollRun.collection.createIndex(
    { organizationId: 1, employerEntityId: 1, activePeriodKey: 1 },
    {
      unique: true,
      partialFilterExpression: {
        employerEntityId: { $type: 'objectId' },
        activePeriodKey: { $type: 'string' },
      },
      name: targetRunIndexName,
    }
  );
  await PayrollSequence.init();
  // SS-16 phase 4: one live pay template run per template and period, one
  // template payslip per employee and month, and the pay setup history.
  await Promise.all([PayrollRun.createIndexes(), Payslip.createIndexes(), PaySetupChange.createIndexes()]);
  // Older deployments allowed multiple provenance rows at the same instant.
  // Preserve conflicting legacy rows in an audit archive, keep the documented
  // manual/import/API precedence, and then enforce one immutable timeline.
  try {
    const conflictArchiveCollection = mongoose.connection.collection('exchange_rate_conflict_archive');
    await conflictArchiveCollection.createIndex(
      { resolutionKey: 1, originalExchangeRateId: 1 },
      { unique: true, name: 'exchange_rate_conflict_archive_unique' }
    );
    const exchangeRateMigration = await consolidateExactInstantDuplicates(
      ExchangeRate.collection,
      { conflictArchiveCollection }
    );
    if (exchangeRateMigration.removedCount > 0) {
      console.log(`Consolidated ${exchangeRateMigration.removedCount} duplicate exchange-rate record(s)`);
    }
    if (exchangeRateMigration.archivedConflictRows > 0) {
      console.log(`Archived ${exchangeRateMigration.archivedConflictRows} conflicting exchange-rate record(s) for audit`);
    }
    await ExchangeRate.createIndexes();
    markExchangeRatesReady();
  } catch (error) {
    if (error?.code !== 'EXCHANGE_RATE_DUPLICATE_CONFLICT' && error?.code !== 11000) {
      throw error;
    }
    markExchangeRatesBlocked({ code: 'EXCHANGE_RATE_HISTORY_REVIEW_REQUIRED' });
    console.error(
      'Exchange-rate history requires review; cross-currency payroll is disabled while core payroll remains available.'
    );
  }
  await payrollSequenceMigrationService.seedCounters();
}

async function startServer() {
  try {
    await mongoose.connect(mongoUri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    await require('./services/compensationPolicyService').seedDefaultCompensationPolicies();
    console.log('Connected to MongoDB (Payroll DB)');
    await migratePayrollIndexes();
    await taxJurisdictionService.seedGlobalDefaults();
    console.log('Seeded global tax jurisdictions');
    const upgradedEmployerBindings = await payrollEmployerEntityService.upgradePlatformTaxBindings();
    if (upgradedEmployerBindings > 0) {
      console.log(`Upgraded ${upgradedEmployerBindings} legal employer tax-pack binding(s)`);
    }

    // Approved salary changes take effect on their own date.
    const applySalaryChanges = () => applyDue().catch((error) => console.error('Due salary changes were not checked:', error.message));
    applySalaryChanges();
    setInterval(applySalaryChanges, 60 * 60 * 1000).unref();

    const payrollScheduler = new MonthlyPayrollScheduler();
    payrollScheduler.initializeScheduler();
    if (getExchangeRateRuntimeState().ready) {
      const exchangeRateScheduler = new ExchangeRateScheduler();
      exchangeRateScheduler.initializeScheduler();
    }
    serviceReady = true;

    return app.listen(PORT, () => {
      console.log(`Payroll Service running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log('MongoDB: Connected and payroll seed ready');
    });
  } catch (error) {
    startupError = error;
    serviceReady = false;
    throw error;
  }
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Payroll startup failed:', error);
    process.exitCode = 1;
  });
}

module.exports = { app, startServer, migratePayrollIndexes };
