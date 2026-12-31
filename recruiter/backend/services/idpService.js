/**
 * IdP Service
 * 
 * Helper service for making Identity Provider API calls
 * Handles token refresh, retries, and provides high-level methods
 */

const { createIdpClient, refreshIdpToken, checkIdpHealth } = require('../config/idpClient');
const User = require('../models/User');

const DEFAULT_IDP_HUB_URL = process.env.NODE_ENV === 'development'
  ? 'http://localhost:4000'
  : 'https://auth.seemplifyai.com';

/** Identity answered, but no longer accepts this person's saved sign-in. */
const signInExpired = (reason) => Object.assign(
  new Error(`${reason} User must re-authenticate.`),
  { code: 'idp_auth_required' }
);

const renewTokens = async (user) => {
  let newTokens;
  try {
    newTokens = await refreshIdpToken(user.idpRefreshToken);
  } catch (refreshError) {
    console.error('❌ Token refresh failed:', refreshError.message);
    throw refreshError.refused ? signInExpired('IdP token refresh failed.') : refreshError;
  }

  user.idpAccessToken = newTokens.accessToken;
  user.idpTokenExpiry = new Date(Date.now() + (newTokens.expiresIn * 1000));
  if (newTokens.refreshToken !== user.idpRefreshToken) {
    user.idpRefreshToken = newTokens.refreshToken;
  }
  await user.save();
  return newTokens.accessToken;
};

/**
 * Execute an IdP API call with automatic token refresh on 401
 * @param {string} userId - SmartHR user ID
 * @param {Function} apiCall - Function that accepts axios client and makes the API call
 * @returns {Promise<any>} - API response data
 * @throws error.code 'idp_auth_required' when the person has to sign in again
 */
const executeWithTokenRefresh = async (userId, apiCall) => {
  // Get user with IdP tokens
  const user = await User.findById(userId)
    .select('+idpAccessToken +idpRefreshToken +idpTokenExpiry');

  if (!user) {
    throw new Error('User not found');
  }

  if (!user.idpAccessToken) {
    throw signInExpired('No IdP access token available.');
  }

  // Check if token is expired (with 60 second buffer)
  const isTokenExpired = user.idpTokenExpiry &&
    new Date(user.idpTokenExpiry) < new Date(Date.now() + 60000);

  let accessToken = user.idpAccessToken;
  if (isTokenExpired && user.idpRefreshToken) {
    console.log('🔄 IdP access token expired, refreshing...');
    accessToken = await renewTokens(user);
  }

  try {
    return await apiCall(createIdpClient(accessToken));
  } catch (error) {
    if (!error.isTokenExpired) throw error;
    if (!user.idpRefreshToken) throw signInExpired('IdP access token expired.');
  }

  console.log('🔄 Received 401, attempting token refresh...');
  accessToken = await renewTokens(user);
  try {
    return await apiCall(createIdpClient(accessToken));
  } catch (error) {
    throw error.isTokenExpired ? signInExpired('IdP authentication failed.') : error;
  }
};

/**
 * Get organization members from IdP
 * @param {string} idpOrganizationId - IdP organization ID
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Members data from IdP
 */
const getOrganizationMembers = async (idpOrganizationId, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.get(`/api/organizations/${idpOrganizationId}/members`);
    return response.data;
  });
};

/**
 * Get single member details from IdP
 * @param {string} idpOrganizationId - IdP organization ID
 * @param {string} memberId - IdP member/account ID
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Member data from IdP
 */
const getOrganizationMember = async (idpOrganizationId, memberId, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.get(`/api/organizations/${idpOrganizationId}/members/${memberId}`);
    return response.data;
  });
};

/**
 * Get organization details from IdP
 * @param {string} idpOrganizationId - IdP organization ID
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Organization data from IdP
 */
const getOrganization = async (idpOrganizationId, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.get(`/api/organizations/${idpOrganizationId}`);
    return response.data;
  });
};

/**
 * Create organization in IdP
 * @param {Object} organizationData - Organization data { name }
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Created organization from IdP
 */
const createOrganization = async (organizationData, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.post('/api/organizations', organizationData);
    return response.data;
  });
};

/**
 * Get organization invitations from IdP
 * @param {string} idpOrganizationId - IdP organization ID
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Invitations data from IdP
 */
const getOrganizationInvitations = async (idpOrganizationId, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.get(`/api/organizations/${idpOrganizationId}/invitations`);
    return response.data;
  });
};

/**
 * Get organization teams from IdP
 * @param {string} idpOrganizationId - IdP organization ID
 * @param {string} userId - SmartHR user ID for authentication
 * @returns {Promise<Object>} - Teams data from IdP
 */
const getOrganizationTeams = async (idpOrganizationId, userId) => {
  return executeWithTokenRefresh(userId, async (client) => {
    const response = await client.get(`/api/organizations/${idpOrganizationId}/teams`);
    return response.data;
  });
};

/**
 * Check if IdP service is available
 * @returns {Promise<boolean>}
 */
const isIdpAvailable = async () => {
  return checkIdpHealth();
};

/**
 * Get IdP management URL for redirecting users
 * @param {string} idpOrganizationId - IdP organization ID (optional)
 * @param {string} section - Section to redirect to (members, invitations, teams)
 * @returns {string} - IdP management URL
 */
const getIdpManagementUrl = (idpOrganizationId = null, section = 'members') => {
  const baseUrl = process.env.IDP_HUB_URL || process.env.OIDC_ISSUER || DEFAULT_IDP_HUB_URL;

  // Map section names to correct IdP routes
  // IdP routes follow pattern: /organizations/:orgId/{section}
  if (idpOrganizationId) {
    switch (section) {
      case 'members':
        return `${baseUrl}/organizations/${idpOrganizationId}/members`;
      case 'invitations':
        return `${baseUrl}/organizations/${idpOrganizationId}/invitations`;
      case 'teams':
        return `${baseUrl}/organizations/${idpOrganizationId}/teams`;
      default:
        return `${baseUrl}/organizations/${idpOrganizationId}`;
    }
  }
  return `${baseUrl}/organizations`;
};

/**
 * Get all organizations from IdP admin API (no user auth required)
 * Used by SmartHR admin panel to sync organizations
 * @param {Object} options - Query options { page, limit, search }
 * @returns {Promise<Object>} - Organizations list from IdP
 */
const getAllOrganizations = async (options = {}) => {
  const { createIdpClient } = require('../config/idpClient');
  const client = createIdpClient(); // No token needed for admin API

  try {
    const response = await client.get('/api/admin/organizations', {
      params: {
        page: options.page || 1,
        limit: options.limit || 100,
        search: options.search || ''
      }
    });
    return response.data;
  } catch (error) {
    console.error('Error fetching organizations from IdP admin API:', error.message);
    // Return empty data on error so admin panel still works with local data
    return { organizations: [], total: 0, page: 1, totalPages: 0 };
  }
};

module.exports = {
  getOrganizationMembers,
  getOrganizationMember,
  getOrganization,
  createOrganization,
  getOrganizationInvitations,
  getOrganizationTeams,
  isIdpAvailable,
  getIdpManagementUrl,
  executeWithTokenRefresh,
  getAllOrganizations
};

