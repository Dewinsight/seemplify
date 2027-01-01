const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const jobController = require('../controllers/jobController');
const authMiddleware = require('../middleware/authMiddleware');
const ownRecord = require('../middleware/ownRecord');
const ownJob = ownRecord('job', (req) => req.params.jobId);
const { requireOrganization, requirePermission } = require('../middleware/organizationMiddleware');
const { requireCredits, deductCredits } = require('../middleware/creditsMiddleware');
const { createPublicJobLimiter } = require('../middleware/requestLimits');
const multer = require('multer');
const path = require('path');
const Job = require('../models/Job');
const Notification = require('../models/Notification');
const User = require('../models/User');
const publicApplicationCapacityService = require('../services/publicApplicationCapacityService');
const publicJobListing = require('../services/publicJobListing');

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => cb(null, `job-upload-${Date.now()}${path.extname(file.originalname)}`)
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['text/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
    if (allowedTypes.includes(file.mimetype) || file.originalname.endsWith('.csv') || file.originalname.endsWith('.xlsx')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV and Excel files are allowed'), false);
    }
  }
});

const publicJobLimiter = createPublicJobLimiter();

// Public endpoint to get all public, active jobs (no authentication required)
// IMPORTANT: This route MUST come before /public/:id to avoid route conflicts
router.get('/public', publicJobLimiter, async (req, res) => {
  try {
    const {
      search,
      location,
      department,
      type,
      remote,
      company,
      orgName,
      sort = 'createdAt',
      order = 'desc',
      page = 1,
      limit = 20
    } = req.query;

    // Jobs an applicant can see: public, open, funded and not past their deadline
    const listed = {
      isPublic: true,
      workflowType: { $ne: 'employee-assessment' },
      status: 'active',
      candidateApplyLimit: { $gt: 0 },
      $and: [publicJobListing.beforeDeadline()]
    };
    const query = { ...listed, $and: [...listed.$and] };
    const Department = require('../models/Department');
    const Organization = require('../models/Organization');

    const text = publicJobListing.containsText(search);
    if (text) {
      query.$and.push({ $or: ['title', 'description', 'requirements', 'skills'].map((field) => ({ [field]: text })) });
    }

    const locations = publicJobListing.filterValues(location);
    if (locations.length) query.location = { $in: locations };

    const types = publicJobListing.filterValues(type);
    if (types.length) query.type = { $in: types };

    const departments = publicJobListing.filterValues(department);
    if (departments.length) {
      query.department = { $in: await Department.find({ name: { $in: departments } }).distinct('_id') };
    }

    if (remote === 'true') query.remote = true;

    // Company filter (organization IDs), or part of a company's name
    const companyName = publicJobListing.containsText(orgName);
    if (company) query.organization = { $in: publicJobListing.idValues(company) };
    if (companyName) {
      query.organization = { $in: await Organization.find({ name: companyName }).distinct('_id') };
    }

    // Pagination
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    // Sort options
    const sortOptions = {};
    sortOptions[sort] = order === 'asc' ? 1 : -1;

    // Execute query
    const jobs = await Job.find(query)
      .select(
        'title department location type level description requirements ' +
        'skills experience education salary benefits remote openings ' +
        'applicationDeadline createdAt candidateApplyLimit publicApplicationCount organization'
      )
      .sort(sortOptions)
      .skip(skip)
      .limit(limitNum)
      .lean();

    // Joined here rather than with populate, so one job with a damaged reference cannot break the page
    const joined = async (Model, field, select) => {
      const ids = jobs.map((job) => job[field]).filter(mongoose.isObjectIdOrHexString);
      const found = new Map((await Model.find({ _id: { $in: ids } }).select(select).lean()).map((item) => [String(item._id), item]));
      jobs.forEach((job) => { job[field] = found.get(String(job[field])) || null; });
    };
    await Promise.all([
      joined(Organization, 'organization', 'name logo website industry size'),
      joined(Department, 'department', 'name')
    ]);

    // Get total count for pagination
    const total = await Job.countDocuments(query);

    // Filter choices. Companies come from every listed job; the rest follow the chosen company.
    const choicesFrom = query.organization ? { ...listed, organization: query.organization } : listed;
    const byName = (left, right) => left.localeCompare(right);
    const [locationNames, typeNames, departmentIds, organizationIds] = await Promise.all([
      Job.distinct('location', choicesFrom),
      Job.distinct('type', choicesFrom),
      Job.distinct('department', choicesFrom),
      Job.distinct('organization', listed)
    ]);
    const [departmentNames, companies] = await Promise.all([
      Department.find({ _id: { $in: departmentIds.filter(mongoose.isObjectIdOrHexString) } }).distinct('name'),
      Organization.find({ _id: { $in: organizationIds.filter(mongoose.isObjectIdOrHexString) } }).select('name').lean()
    ]);
    const filterOptions = {
      locations: locationNames.filter(Boolean).sort(byName),
      departments: departmentNames.filter(Boolean).sort(byName),
      types: typeNames.filter(Boolean).sort(byName),
      companies: companies.filter((item) => item.name).sort((left, right) => byName(left.name, right.name))
    };

    res.json({
      jobs: jobs.map((job) => ({
        ...job,
        ...publicJobListing.applicationState(job)
      })),
      pagination: {
        total,
        page: pageNum,
        pages: Math.ceil(total / limitNum),
        limit: limitNum
      },
      filters: filterOptions
    });

  } catch (error) {
    console.error('Error fetching public jobs:', error);
    res.status(500).json({ msg: 'Server error' });
  }
});

// Public endpoint to get job by ID (no authentication required)
router.get('/public/:id', publicJobLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(404).json({ msg: 'Public job not found' });

    await publicApplicationCapacityService.reconcileInflatedCount({ jobId: id });
    const job = await Job.findOne({ 
      _id: id,
      isPublic: true,
      status: 'active',
      candidateApplyLimit: { $gt: 0 }
    }).select(
      'title department location type level description requirements responsibilities ' +
      'skills experience education salary benefits remote openings applicationDeadline ' +
      'publicSlug publicUrl createdAt organization candidateApplyLimit publicApplicationCount'
    ).populate('department', 'name')
     .populate('organization', 'name logo website industry size');

    if (!job) {
      return res.status(404).json({ msg: 'Public job not found' });
    }

    // Count the view, unless this is only the page title being prepared
    if (req.query.countView !== 'false') {
      await Job.findByIdAndUpdate(job._id, {
        $inc: { 'analytics.publicViews': 1 }
      });
    }

    res.json({
      ...job.toObject(),
      ...publicJobListing.applicationState(job)
    });
  } catch (error) {
    console.error('Error fetching public job:', error);
    res.status(500).json({ msg: 'Server error' });
  }
});

// The legacy endpoint below performed a global email lookup and could attach a
// candidate from another tenant. Keep an explicit tombstone ahead of it so old
// clients receive an actionable response while no request can reach that code.
router.post('/public/apply', (_req, res) => res.status(410).json({
  code: 'PUBLIC_APPLICATION_ENDPOINT_RETIRED',
  msg: 'Use the public candidate and shortlist application flow.'
}));

// Retained temporarily as unreachable migration reference. The tombstone
// above always terminates the matching request first.
router.post('/public/apply', async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      email,
      phone,
      coverLetter,
      jobId,
      cvData,
      source,
      isOrganizationStaff
    } = req.body;
    
    // Validate required fields
    if (!firstName || !lastName || !email || !jobId) {
      return res.status(400).json({ msg: 'Missing required fields' });
    }

    // Find the job
    const job = await Job.findById(jobId);
    if (!job) {
      return res.status(404).json({ msg: 'Job not found' });
    }

    // Check if job is public and active
    if (!job.isPublic || job.status !== 'active') {
      return res.status(400).json({ msg: 'Job is not accepting public applications' });
    }

    // Create or find candidate
    const Candidate = require('../models/Candidate');
    let candidate = await Candidate.findOne({ email });
    
    if (!candidate) {
      // Create new candidate
      candidate = new Candidate({
        firstName,
        lastName,
        email,
        phone,
        position: cvData?.personalInfo?.position || '',
        experience: cvData?.experience || '',
        skills: cvData?.skills ? cvData.skills.join(', ') : '',
        education: cvData?.education || '',
        location: cvData?.personalInfo?.location || '',
        source: source || 'public',
        notes: coverLetter || '',
        // Store parsed CV data
        cvData: {
          resumeText: cvData?.resumeText || '',
          summary: cvData?.summary || '',
          strengths: cvData?.strengths || [],
          parseSuccess: cvData?.parseSuccess || false,
          aiSuccess: cvData?.aiSuccess || false
        },
        isInternalCandidate: Boolean(isOrganizationStaff)
      });
      
      await candidate.save();

      // Create activity notification for all organization members
      try {
        if (job.createdBy) {
          await Notification.createCandidateUploadedNotification(job.createdBy, candidate);
          console.log(`📢 Public candidate application notifications sent to organization for: ${candidate.firstName} ${candidate.lastName}`);
        }
      } catch (notificationError) {
        console.error(`⚠️ Failed to create notifications for candidate ${candidate._id}:`, notificationError.message);
        // Don't fail candidate creation if notification fails
      }
    } else {
      // Update existing candidate with new information if provided
      if (phone && !candidate.phone) candidate.phone = phone;
      if (cvData?.personalInfo?.position && !candidate.position) candidate.position = cvData.personalInfo.position;
      if (cvData?.experience && !candidate.experience) candidate.experience = cvData.experience;
      if (cvData?.skills && !candidate.skills) candidate.skills = cvData.skills.join(', ');
      if (cvData?.education && !candidate.education) candidate.education = cvData.education;
      if (cvData?.personalInfo?.location && !candidate.location) candidate.location = cvData.personalInfo.location;
      if (typeof isOrganizationStaff !== 'undefined') {
        candidate.isInternalCandidate = typeof isOrganizationStaff === 'string'
          ? isOrganizationStaff.toLowerCase() === 'true'
          : Boolean(isOrganizationStaff);
      }
      
      await candidate.save();
    }

    // Check if candidate is already applied to this job
    const existingApplication = job.applicants.find(app => 
      app.candidate.toString() === candidate._id.toString()
    );

    if (existingApplication) {
      return res.status(400).json({ msg: 'You have already applied to this job' });
    }

    // Check if job has reached its candidate apply limit
    if (job.candidateApplyLimit > 0 && job.publicApplicationCount >= job.candidateApplyLimit) {
      return res.status(400).json({ 
        msg: 'This job has reached its maximum number of applications',
        error: 'APPLICATION_LIMIT_REACHED',
        limit: job.candidateApplyLimit
      });
    }

    // Check if pipeline stages exist
    const InterviewStage = require('../models/InterviewStage');
    const firstStage = await InterviewStage.findOne({ 
      jobId: job._id, 
      isActive: true 
    }).sort('order');
    
    // Build applicant data
    // For public applications, use job's createdBy or organization as changedBy for statusHistory
    const statusHistoryChangedBy = job.createdBy || job.organization;
    
    const applicantData = {
      candidate: candidate._id,
      status: 'applied',
      appliedAt: new Date(),
      source: source || 'public',
      notes: coverLetter || 'Applied through public job page',
      statusHistory: [{
        status: 'applied',
        changedBy: statusHistoryChangedBy,
        changedAt: new Date(),
        notes: 'Applied through public job page'
      }]
    };
    
    // If pipeline stages exist, assign the first stage
    if (firstStage) {
      applicantData.currentStage = {
        stageId: firstStage._id,
        stageName: firstStage.name,
        enteredAt: new Date()
      };
      applicantData.stageHistory = [{
        stageId: firstStage._id,
        stageName: firstStage.name,
        enteredAt: new Date()
      }];
    }
    
    // Add candidate to job's applicants array
    job.applicants.push(applicantData);

    // Check if this application fills the job
    const newCount = (job.publicApplicationCount || 0) + 1;
    const isNowFull = job.candidateApplyLimit > 0 && newCount >= job.candidateApplyLimit;

    // Increment public application count (for limit tracking)
    job.publicApplicationCount = newCount;

    // Also update analytics
    if (!job.analytics) job.analytics = {};
    job.analytics.publicApplications = (job.analytics.publicApplications || 0) + 1;
    job.analytics.applications = (job.analytics.applications || 0) + 1;

    await job.save();

    // Send application confirmation email
    try {
      // Populate job organization for email service
      await job.populate('organization');
      
      const candidateEmailNotificationService = require('../services/candidateEmailNotificationService');
      await candidateEmailNotificationService.sendApplicationConfirmationEmail({
        candidate,
        job,
        coverLetter: coverLetter
      });
    } catch (emailError) {
      console.error('❌ Error sending application confirmation email:', emailError);
      // Don't fail the application if email fails
    }

    // Send notification if job just reached limit
    if (isNowFull) {
      try {
        await job.populate(['organization', 'hiringManager']);
        const candidateEmailNotificationService = require('../services/candidateEmailNotificationService');
        await candidateEmailNotificationService.sendJobApplicationLimitReachedEmail({ job });
        console.log(`📧 Sent application limit reached notification for job: ${job.title}`);
      } catch (emailError) {
        console.error('❌ Failed to send limit reached email:', emailError);
        // Don't fail the application if email fails
      }
    }

    res.json({
      success: true,
      msg: 'Application submitted successfully',
      candidate: {
        id: candidate._id,
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email
      }
    });
  } catch (error) {
    console.error('Error submitting public application:', error);
    res.status(500).json({ msg: 'Server error' });
  }
});

// Job routes - with credits middleware
router.post('/bulk-upload', authMiddleware, requireOrganization, requireCredits('bulkUpload', 'job'), upload.single('jobsFile'), deductCredits, jobController.bulkUploadJobs);
router.post('/', authMiddleware, requireOrganization, requireCredits('createJob', 'job'), deductCredits, jobController.createJob);
router.get('/', authMiddleware, requireOrganization, jobController.getAllJobs);
// Bulk job deletion - place BEFORE dynamic :id routes
router.delete('/bulk', authMiddleware, requireOrganization, jobController.bulkDeleteJobs);
router.get('/:id', authMiddleware, requireOrganization, jobController.getJobById);
router.put('/:id', authMiddleware, requireOrganization, jobController.updateJob);
router.delete('/:id', authMiddleware, requireOrganization, jobController.deleteJob);

// Embedding routes - with credits middleware for AI matching
router.get('/:id/embedding-status', authMiddleware, requireOrganization, jobController.getJobEmbeddingStatus);
router.post('/:id/create-embedding', authMiddleware, requireOrganization, requireCredits('reEmbed', 'job'), deductCredits, jobController.createJobEmbedding);
router.get('/:id/matching-candidates', authMiddleware, requireOrganization, requireCredits('aiMatching', 'matching'), deductCredits, jobController.getMatchingCandidates);
router.get('/:jobId/candidate/:candidateId/explanation', authMiddleware, requireOrganization, ownJob, jobController.getCandidateExplanation);

// Shortlist routes - IMPORTANT: Specific routes MUST come before generic ones
// Bulk shortlist operations (most specific first)
router.post('/:jobId/shortlist/bulk-move-to-pipeline', authMiddleware, requireOrganization, ownJob, jobController.bulkMoveShortlistToPipeline);
router.post('/:jobId/shortlist/bulk-remove', authMiddleware, requireOrganization, ownJob, jobController.bulkRemoveFromShortlist);
router.post('/:jobId/shortlist/bulk', authMiddleware, requireOrganization, ownJob, jobController.bulkAddCandidatesToShortlist);

// Ranked shortlist
router.get('/:jobId/shortlist/rank', authMiddleware, requireOrganization, ownJob, jobController.getRankedShortlist);
router.delete('/:jobId/shortlist-ranking', authMiddleware, requireOrganization, ownJob, jobController.clearShortlistRanking);

// Single candidate operations
router.patch('/:jobId/shortlist/:candidateId/status', authMiddleware, requireOrganization, ownJob, jobController.updateShortlistCandidateStatus);
router.delete('/:jobId/shortlist/:candidateId', authMiddleware, requireOrganization, ownJob, jobController.removeCandidateFromShortlist);

// Generic shortlist operations (most generic last)
router.post('/:jobId/shortlist', authMiddleware, requireOrganization, ownJob, jobController.addCandidateToShortlist);
router.get('/:jobId/shortlist', authMiddleware, requireOrganization, ownJob, jobController.getShortlist);

// Public shortlist route for job applications
router.post('/public/:jobId/shortlist', jobController.addCandidateToShortlist);

// Interview Questions Routes - with credits for AI generation
router.post('/:jobId/interview-questions', authMiddleware, requireOrganization, ownJob, jobController.createInterviewQuestion);
router.get('/:jobId/interview-questions', authMiddleware, requireOrganization, ownJob, jobController.getInterviewQuestions);
router.get('/:jobId/interview-questions/stats', authMiddleware, requireOrganization, ownJob, jobController.getInterviewQuestionsStats);
router.post('/:jobId/interview-questions/generate', authMiddleware, requireOrganization, ownJob, requireCredits('generateQuestions', 'question'), deductCredits, jobController.generateInterviewQuestions);
router.post('/:jobId/interview-questions/generate-optimized', authMiddleware, requireOrganization, ownJob, requireCredits('generateQuestions', 'question'), deductCredits, jobController.generateOptimizedInterviewQuestions);
router.post('/:jobId/interview-questions/bulk', authMiddleware, requireOrganization, ownJob, jobController.bulkCreateInterviewQuestions);
router.get('/interview-questions/:questionId', authMiddleware, requireOrganization, jobController.getInterviewQuestion);
router.put('/interview-questions/:questionId', authMiddleware, requireOrganization, jobController.updateInterviewQuestion);
router.delete('/interview-questions/:questionId', authMiddleware, requireOrganization, jobController.deleteInterviewQuestion);
router.get('/interview-questions/:questionId/analyze-quality', authMiddleware, requireOrganization, jobController.analyzeInterviewQuestionQuality);
router.post('/interview-questions/:questionId/feedback', authMiddleware, requireOrganization, jobController.submitInterviewQuestionFeedback);
router.get('/:jobId/interview-questions/performance-insights', authMiddleware, requireOrganization, ownJob, jobController.getInterviewQuestionsPerformanceInsights);

// New Pipeline Management Routes
router.post('/:jobId/applicants', authMiddleware, requireOrganization, ownJob, jobController.addCandidateToJobPipeline);
router.get('/:jobId/pipeline/detailed', authMiddleware, requireOrganization, ownJob, jobController.getDetailedPipeline);
router.get('/:jobId/pipeline/export/excel', authMiddleware, requireOrganization, ownJob, jobController.exportPipelineExcelReport);
router.get('/:jobId/pipeline/analytics', authMiddleware, requireOrganization, ownJob, jobController.getPipelineAnalytics);
router.post('/:jobId/candidates/:candidateId/advance', authMiddleware, requireOrganization, ownJob, jobController.advanceCandidateToStage);
router.post('/:jobId/candidates/:candidateId/keep-in-view', authMiddleware, requireOrganization, ownJob, jobController.keepCandidateInView);
router.get('/:jobId/pipeline/stage-analytics', authMiddleware, requireOrganization, ownJob, jobController.getStageAnalytics);
router.put('/:jobId/candidates/:candidateId/stages/:stageId/result', authMiddleware, requireOrganization, ownJob, jobController.updateStageResult);
router.post('/:jobId/candidates/:candidateId/stages/:stageId/schedule-interview', authMiddleware, requireOrganization, ownJob, jobController.scheduleInterview);
router.delete('/:jobId/candidates/:candidateId', authMiddleware, requireOrganization, ownJob, jobController.removeCandidateFromPipeline);
router.post('/:jobId/pipeline/bulk-move', authMiddleware, requireOrganization, ownJob, jobController.bulkMoveCandidates);
router.post('/:jobId/pipeline/bulk-keep-in-view', authMiddleware, requireOrganization, ownJob, jobController.bulkKeepCandidatesInView);

// Stage Template Routes
router.post('/:jobId/save-as-template', authMiddleware, requireOrganization, ownJob, jobController.saveStagesAsTemplate);
router.post('/:jobId/apply-template', authMiddleware, requireOrganization, ownJob, jobController.applyTemplate);

// Feedback Routes
router.get('/:jobId/all-feedback', authMiddleware, requireOrganization, ownJob, jobController.getAllJobFeedback);
router.get('/:jobId/feedback-leaderboard', authMiddleware, requireOrganization, ownJob, jobController.getFeedbackLeaderboard);

// Feedback Form Configuration Routes
const feedbackFormController = require('../controllers/feedbackFormController');
router.get('/:jobId/feedback-form-config', authMiddleware, requireOrganization, ownJob, feedbackFormController.getJobFeedbackConfig);
router.put('/:jobId/feedback-form-config', authMiddleware, requireOrganization, ownJob, feedbackFormController.updateJobFeedbackConfig);
router.get('/:jobId/feedback-form-preview', authMiddleware, requireOrganization, ownJob, feedbackFormController.getJobFeedbackFormPreview);

// AI Match Cache Routes
router.post('/:jobId/invalidate-ai-cache', authMiddleware, requireOrganization, ownJob, jobController.invalidateAICache);
router.get('/:jobId/ai-cache-stats', authMiddleware, requireOrganization, ownJob, jobController.getAICacheStats);

// Admin/Fix Routes
router.post('/admin/fix-public-counts', authMiddleware, requireOrganization, async (req, res) => {
  try {
    const organizationId = req.user.currentOrganization;
    
    // Find all public jobs for this organization
    const publicJobs = await Job.find({ 
      organization: organizationId,
      isPublic: true 
    });
    
    let fixed = 0;
    let skipped = 0;
    const results = [];
    
    for (const job of publicJobs) {
      const reconciliation = await publicApplicationCapacityService.reconcileInflatedCount({
        jobId: job._id,
        organizationId
      });
      if (reconciliation?.repaired) {
        results.push({
          jobId: job._id,
          title: job.title,
          oldCount: reconciliation.previousCount,
          newCount: reconciliation.applicationCount,
          fixed: true
        });
        fixed++;
      } else {
        skipped++;
      }
    }
    
    res.json({
      success: true,
      message: `Fixed ${fixed} jobs, ${skipped} were already correct`,
      totalJobs: publicJobs.length,
      fixed,
      skipped,
      results
    });
  } catch (error) {
    console.error('Error fixing public counts:', error);
    res.status(500).json({ 
      success: false,
      message: 'Failed to fix public application counts',
      error: error.message 
    });
  }
});

module.exports = router; 
