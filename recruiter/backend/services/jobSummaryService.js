const mongoose = require('mongoose');
const Job = require('../models/Job');
const Department = require('../models/Department');
const { jobWorkflowFilter } = require('../utils/jobWorkflow');

/**
 * Every job a company has, with only what a list needs. Applicants are counted
 * in the database, so a company with hundreds of jobs still gets a small answer.
 */
async function listJobSummaries({ organizationId, workflowType, status }) {
  if (!mongoose.isObjectIdOrHexString(organizationId)) return [];
  const jobs = await Job.aggregate([
    { $match: { organization: new mongoose.Types.ObjectId(String(organizationId)), ...jobWorkflowFilter(workflowType), ...(status ? { status: String(status) } : {}) } },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $project: {
        title: 1, location: 1, type: 1, remote: 1, status: 1, isPublic: 1, workflowType: 1,
        applicationDeadline: 1, createdAt: 1, department: 1, level: 1, priority: 1, openings: 1, isEmbedded: 1,
        // People moved to the pipeline are already among the applicants.
        applicantCount: {
          $add: [
            { $size: { $ifNull: ['$applicants', []] } },
            { $size: { $filter: { input: { $ifNull: ['$shortlist', []] }, cond: { $ne: ['$$this.status', 'moved_to_pipeline'] } } } }
          ]
        }
      }
    }
  ]).allowDiskUse(true);

  const ids = [...new Set(jobs.map((job) => job.department).filter(mongoose.isObjectIdOrHexString).map(String))];
  const departments = new Map((await Department.find({ _id: { $in: ids } }).select('name').lean()).map((item) => [String(item._id), item]));
  return jobs.map((job) => ({ ...job, department: departments.get(String(job.department)) || null }));
}

module.exports = { listJobSummaries };
