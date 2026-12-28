const axios = require('axios');
const FormData = require('form-data');
const { candidateTotals, jobTotals } = require('./recruitmentTotalsService');

const listCounts = (counts, unit = '', limit) => Object.entries(counts).slice(0, limit).map(([name, count]) => `${name}: ${count}${unit}`).join(', ');

/**
 * Tool Service - Provides AI with access to all backend APIs as tools
 * This allows the AI to determine which APIs to call based on user requests
 */
class ToolService {
  constructor(baseURL = null) {
    // Auto-detect environment and set appropriate base URL
    if (!baseURL) {
      const isProduction = process.env.NODE_ENV === 'production' || 
                          process.env.WEBSITE_HOSTNAME || 
                          process.env.AZURE_FUNCTIONS_ENVIRONMENT;
      
      this.baseURL = isProduction 
        ? 'https://api.seemplifyai.com'
        : 'http://localhost:5001';
    } else {
      this.baseURL = baseURL;
    }
    
    console.log(`🔧 ToolService initialized with baseURL: ${this.baseURL}`);
    this.tools = this.registerAllTools();
  }

  /**
   * Register all available tools/APIs
   */
  registerAllTools() {
    return {
      // Candidate Management Tools
      get_all_candidates: {
        name: 'get_all_candidates',
        description: 'Get all candidates from the database with optional filtering',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Filter by candidate status (New, Reviewed, Interview, Hired, Rejected)' },
            position: { type: 'string', description: 'Filter by position/job title' },
            skills: { type: 'string', description: 'Filter by skills' },
            limit: { type: 'number', description: 'Limit number of results' }
          }
        },
        execute: this.getAllCandidates.bind(this)
      },

      get_candidate_by_id: {
        name: 'get_candidate_by_id',
        description: 'Get detailed information about a specific candidate',
        parameters: {
          type: 'object',
          properties: {
            candidateId: { type: 'string', description: 'The candidate ID', required: true }
          },
          required: ['candidateId']
        },
        execute: this.getCandidateById.bind(this)
      },

      // INFORMATION-ONLY AI ASSISTANT
      // All create/update/delete tools removed - AI Assistant only provides navigation guides
      // Users must use the actual UI pages to perform actions

      // Analytics and Reporting Tools
      get_candidate_analytics: {
        name: 'get_candidate_analytics',
        description: 'Get comprehensive analytics about the candidate pool',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.getCandidateAnalytics.bind(this)
      },

      get_job_analytics: {
        name: 'get_job_analytics',
        description: 'Get comprehensive analytics about job postings',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.getJobAnalytics.bind(this)
      },

      get_hiring_analytics: {
        name: 'get_hiring_analytics',
        description: 'Get comprehensive hiring analytics and insights',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.getHiringAnalytics.bind(this)
      },

      get_matching_report: {
        name: 'get_matching_report',
        description: 'Get AI-powered matching report for a specific job',
        parameters: {
          type: 'object',
          properties: {
            jobId: { type: 'string', required: true }
          },
          required: ['jobId']
        },
        execute: this.getMatchingReport.bind(this)
      },

      // User and Profile Tools
      get_user_profile: {
        name: 'get_user_profile',
        description: 'Get current user profile information',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.getUserProfile.bind(this)
      },

      get_dashboard_analytics: {
        name: 'get_dashboard_analytics',
        description: 'Get dashboard analytics for the current user',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.getDashboardAnalytics.bind(this)
      },

      // Search and Discovery Tools
      search_candidates: {
        name: 'search_candidates',
        description: 'Search candidates by keywords, skills, position, etc.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', required: true, description: 'Search query' },
            filters: { type: 'object', description: 'Additional filters (status, position, etc.)' }
          },
          required: ['query']
        },
        execute: this.searchCandidates.bind(this)
      },

      // search_jobs - REMOVED: Now handled by JobAgent

      // AI Tools
      // generate_job_description - REMOVED: Now built into JobAgent's create_job process

      test_ai_connection: {
        name: 'test_ai_connection',
        description: 'Test the AI/OpenAI connection',
        parameters: {
          type: 'object',
          properties: {}
        },
        execute: this.testAIConnection.bind(this)
      }
    };
  }

  /**
   * Extract organization ID from JWT token
   */
  extractOrganizationFromToken(authToken) {
    if (!authToken) {
      throw new Error('Authentication token required');
    }
    
    try {
      const jwt = require('jsonwebtoken');
      const token = authToken.replace('Bearer ', '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const organizationId = decoded.user.currentOrganization;
      
      if (!organizationId) {
        throw new Error('User must belong to an organization to access data');
      }
      
      return organizationId;
    } catch (error) {
      console.error('Error decoding auth token:', error);
      throw new Error('Invalid authentication token');
    }
  }

  /**
   * Get available tools for the AI
   */
  getAvailableTools() {
    return Object.keys(this.tools).map(toolName => ({
      name: toolName,
      description: this.tools[toolName].description,
      parameters: this.tools[toolName].parameters
    }));
  }

  /**
   * Execute a tool by name with parameters
   */
  async executeTool(toolName, parameters, authToken = null) {
    const tool = this.tools[toolName];
    if (!tool) {
      throw new Error(`Tool '${toolName}' not found`);
    }

    try {
      console.log(`🔧 Executing tool: ${toolName}`, parameters);
      const result = await tool.execute(parameters, authToken);
      console.log(`✅ Tool '${toolName}' executed successfully`);
      return result;
    } catch (error) {
      console.error(`❌ Error executing tool '${toolName}':`, error.message);
      throw error;
    }
  }

  /**
   * Helper method to make authenticated API requests
   */
  async makeRequest(method, endpoint, data = null, authToken = null) {
    if (!authToken) throw new Error('Authentication token required');

    const config = {
      method,
      url: `${this.baseURL}${endpoint}`,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken && { 'Authorization': `Bearer ${authToken}` })
      },
      ...(data && { data })
    };

    const response = await axios(config);
    return response.data;
  }

  // Tool Implementation Methods

  async getAllCandidates(params, authToken) {
    const Candidate = require('../models/Candidate');
    const organizationId = this.extractOrganizationFromToken(authToken);
    
    // Build query based on parameters with organization filtering
    let query = { organization: organizationId };
    if (params.status) query.status = params.status;
    if (params.position) query.position = new RegExp(params.position, 'i'); // Case-insensitive search
    if (params.skills) query.skills = new RegExp(params.skills, 'i'); // Case-insensitive search
    
    const limit = parseInt(params.limit) || 100;
    
    console.log(`🔒 Getting candidates for organization: ${organizationId}`);
    const candidates = await Candidate.find(query).limit(limit);
    return candidates;
  }

  async getCandidateById(params, authToken) {
    const Candidate = require('../models/Candidate');
    const organizationId = this.extractOrganizationFromToken(authToken);
    
    console.log(`🔒 Getting candidate ${params.candidateId} for organization: ${organizationId}`);
    const candidate = await Candidate.findOne({ _id: params.candidateId, organization: organizationId });
    return candidate;
  }

  // REMOVED: Action methods - AI Assistant is information-only
  // Users must use the UI to create, update, or delete candidates

  // Job-related methods - REMOVED: Now handled by JobAgent
  // These methods have been moved to the JobAgent and AiJobService
  
  /*
  async getAllJobs(params, authToken) {
    // MOVED TO: JobAgent.processListJobs() -> AiJobService.listJobs()
  }

  async getJobById(params, authToken) {
    // MOVED TO: JobAgent.processGetJobById() -> AiJobService.getJobById()
  }

  async createJob(params, authToken) {
    // MOVED TO: JobAgent.processCreateJob() -> AiJobService.createJobAndEmbed()
    // Data mapping logic moved to JobAgent._prepareJobData()
  }

  async updateJob(params, authToken) {
    // MOVED TO: JobAgent.processUpdateJob() -> AiJobService.updateJobAndEmbed()
  }

  async deleteJob(params, authToken) {
    // MOVED TO: JobAgent.processDeleteJob() -> AiJobService.deleteJobAndEmbed()
  }

  async getMatchingCandidatesForJob(params, authToken) {
    // MOVED TO: JobAgent.processGetMatchingCandidates() -> AiJobService.getMatchingCandidatesForJob()
  }

  async createJobEmbedding(params, authToken) {
    // MOVED TO: AiJobService.createJobAndEmbed() (automatic embedding creation)
  }
  */

  async getCandidateAnalytics(params, authToken) {
    const { total, byStatus, byPosition } = await candidateTotals(this.extractOrganizationFromToken(authToken));
    const topPositions = Object.fromEntries(Object.entries(byPosition).slice(0, 25));
    return {
      totalCandidates: total,
      statusDistribution: byStatus,
      positionDistribution: topPositions,
      summary: `There are ${total} candidates in your company.`,
      details: { byStatus: listCounts(byStatus, ' candidates'), topPositions: listCounts(topPositions, '', 5) }
    };
  }

  async getJobAnalytics(params, authToken) {
    const { total, byStatus, byType, byDepartment } = await jobTotals(this.extractOrganizationFromToken(authToken));
    const departments = Object.fromEntries(Object.entries(byDepartment).map(([name, jobs]) => [name, jobs.total]).sort((a, b) => b[1] - a[1]));
    return {
      totalJobs: total,
      statusDistribution: byStatus,
      departmentDistribution: departments,
      typeDistribution: byType,
      summary: `There are ${total} jobs in your company.`,
      details: { byStatus: listCounts(byStatus, ' jobs'), byDepartment: listCounts(departments, '', 5), byType: listCounts(byType) }
    };
  }

  async getHiringAnalytics(params, authToken) {
    return await this.makeRequest('GET', '/api/ai/hiring-analytics', null, authToken);
  }

  async getMatchingReport(params, authToken) {
    return await this.makeRequest('GET', `/api/ai/matching-report/${params.jobId}`, null, authToken);
  }

  async getUserProfile(params, authToken) {
    return await this.makeRequest('GET', '/api/users/profile', null, authToken);
  }

  async getDashboardAnalytics(params, authToken) {
    return await this.makeRequest('GET', '/api/users/analytics', null, authToken);
  }

  async searchCandidates(params, authToken) {
    // This would need to be implemented as a search endpoint
    // For now, we'll use the get all candidates with filtering
    return await this.getAllCandidates({ ...params.filters }, authToken);
  }

  // async searchJobs(params, authToken) {
  //   // MOVED TO: JobAgent.processListJobs() with search capabilities
  // }

  // async generateJobDescription(params, authToken) {
  //   // MOVED TO: JobAgent AI generation built into create_job process
  // }

  async testAIConnection(params, authToken) {
    return await this.makeRequest('GET', '/api/ai/test-connection', null, authToken);
  }
}

module.exports = ToolService; 
