'use client';

import { useState } from 'react';
import { useCalibrationSessions, useReviewCycles, useUserContext } from '@/lib/hooks';
import api from '@/lib/api';
import { downloadResultsCsv } from '@/lib/appraisal-results';
import {
  Typography, Box, Button, Card, CardContent, Chip,
  Grid, Dialog, DialogTitle, DialogContent, DialogActions, TextField,
  Table, TableHead, TableRow, TableCell, TableBody, Alert,
  LinearProgress, Tooltip
} from '@mui/material';
import {
  Add,
  PlayArrow,
  CheckCircle,
  Insights,
  Assessment,
  Balance,
  TrendingUp,
  TrendingDown,
} from '@/components/SeemplifyMuiIcons';
import { BusyMark } from '@/components/BusyMark';
interface CalibrationReview {
  employeeId: string; employeeName?: string; originalSelfRating?: number; originalManagerRating: number;
  calibratedRating?: number; calibrationNotes?: string; performanceBucket?: string; decision: string;
}
interface CalibrationSession {
  _id: string; title: string; status: string; completedAt?: string; reviewsUnderCalibration: CalibrationReview[];
  summary?: { totalReviews: number; reviewsAdjusted: number; averageOriginalRating?: number; averageCalibratedRating?: number };
  actualDistribution?: Record<string, number>;
  aiInsights?: { ratingDistributionAnalysis?: string; potentialBiasFlags: Array<{ type: string; description: string }> };
}
interface CycleSummary { _id: string; title: string; status: string }
interface ExportReview { employeeId: string; originalRating?: number; calibratedRating?: number; decision: string; notes?: string }


function getApiErrorMessage(error: unknown, fallback: string) {
  const candidate = error as { response?: { data?: { error?: string; message?: string } } };
  return candidate.response?.data?.error || candidate.response?.data?.message || fallback;
}

export default function CalibrationPage() {
  const { isHRAdmin, isLoading: userLoading } = useUserContext();
  const { cycles: rawCycles, isLoading: cyclesLoading, isError: cyclesError, mutate: refreshCycles } = useReviewCycles();
  const cycles = rawCycles as CycleSummary[];
  const { sessions: rawSessions, isLoading, isError: sessionsError, mutate } = useCalibrationSessions();
  const sessions = rawSessions as CalibrationSession[];
  
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<CalibrationSession | null>(null);
  const [newSession, setNewSession] = useState({
    reviewCycleId: '',
    title: '',
    scheduledDate: ''
  });
  const [aiInsightsLoading, setAiInsightsLoading] = useState('');
  const [aiInsightsError, setAiInsightsError] = useState('');
  const [error, setError] = useState('');
  const [editingReview, setEditingReview] = useState<{ index: number; name: string; originalRating: number } | null>(null);
  const [decisionForm, setDecisionForm] = useState({ rating: '3', notes: '' });
  const [saving, setSaving] = useState(false);
  const [retryingSessions, setRetryingSessions] = useState(false);
  const [retryingCycles, setRetryingCycles] = useState(false);

  if (userLoading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight="50vh">
        <BusyMark aria-label="Loading calibration sessions" />
      </Box>
    );
  }

  if (!isHRAdmin) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight="50vh">
        <Alert severity="error">
          Access denied. Only HR Administrators can access calibration.
        </Alert>
      </Box>
    );
  }

  const handleCreateSession = async () => {
    if (cyclesError || cyclesLoading || retryingCycles) return;
    setError('');
    try {
      const cycle = cycles?.find((c: CycleSummary) => c._id === newSession.reviewCycleId);
      await api.post('/calibration', {
        ...newSession,
        title: newSession.title || `Calibration - ${cycle?.title || 'Review Cycle'}`
      });
      setDialogOpen(false);
      setNewSession({ reviewCycleId: '', title: '', scheduledDate: '' });
      mutate();
    } catch (error) {
      setError(getApiErrorMessage(error, 'Could not create calibration session.'));
    }
  };

  const retrySessions = async () => {
    setRetryingSessions(true);
    try { await mutate(); }
    catch { /* The session hook retains the error and existing records. */ }
    finally { setRetryingSessions(false); }
  };

  const retryCycles = async () => {
    setRetryingCycles(true);
    try { await refreshCycles(); }
    catch { /* Keep the dialog and its draft available for another retry. */ }
    finally { setRetryingCycles(false); }
  };

  const handleStartSession = async (sessionId: string) => {
    try {
      await api.post(`/calibration/${sessionId}/start`, {});
      mutate();
    } catch (error) {
      setError(getApiErrorMessage(error, 'Could not start calibration session.'));
    }
  };

  const handleCompleteSession = async (sessionId: string) => {
    try {
      const response = await api.post(`/calibration/${sessionId}/complete`, {});
      if (selectedSession?._id === sessionId) setSelectedSession(response.data.data);
      mutate();
    } catch (error) {
      setError(getApiErrorMessage(error, 'Could not complete calibration.'));
    }
  };

  const saveDecision = async () => {
    if (!editingReview || !selectedSession) return;
    setSaving(true); setError('');
    try {
      const rating = Number(decisionForm.rating);
      const response = await api.put(`/calibration/${selectedSession._id}/reviews/${editingReview.index}`, {
        calibratedRating: rating, calibrationNotes: decisionForm.notes,
        decision: rating === editingReview.originalRating ? 'approved' : 'adjusted'
      });
      setSelectedSession(response.data.data); setEditingReview(null); await mutate();
    } catch (requestError) { setError(getApiErrorMessage(requestError, 'Could not save the calibration decision.')); }
    finally { setSaving(false); }
  };

  const handleGenerateInsights = async (sessionId: string) => {
    setAiInsightsLoading(sessionId);
    setAiInsightsError('');
    try {
      await api.post(`/calibration/${sessionId}/ai-insights`, {});
      mutate();
    } catch (error) {
      console.error('Error generating insights:', error);
      setAiInsightsError(getApiErrorMessage(error, 'AI calibration insights could not be generated.'));
    } finally {
      setAiInsightsLoading('');
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed': return 'success';
      case 'in_progress': return 'warning';
      case 'scheduled': return 'info';
      case 'cancelled': return 'error';
      default: return 'default';
    }
  };

  const activeSessions = sessions?.filter((s: CalibrationSession) => s.status !== 'completed') || [];
  const completedSessions = sessions?.filter((s: CalibrationSession) => s.status === 'completed') || [];

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
        <Typography variant="h4" fontWeight="bold">
          Rating Calibration
        </Typography>
        <Button
          variant="contained"
          startIcon={<Add />}
          onClick={() => setDialogOpen(true)}
        >
          New Session
        </Button>
      </Box>

      {error && !dialogOpen && !selectedSession && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {isLoading && !sessionsError && <Box sx={{ py: 3 }}><BusyMark aria-label="Loading calibration sessions" /></Box>}
      {sessionsError && <Alert severity="error" aria-busy={retryingSessions} sx={{ mb: 2 }} action={<Button color="inherit" disabled={retryingSessions} onClick={() => void retrySessions()}>{retryingSessions ? 'Retrying…' : 'Retry sessions'}</Button>}>Could not load calibration sessions. Try again to see the latest sessions.</Alert>}

      {aiInsightsError && (
        <Alert
          severity="error"
          sx={{ mb: 3 }}
          action={(
            <Button color="inherit" size="small" href="/settings/ai">
              Review AI settings
            </Button>
          )}
          onClose={() => setAiInsightsError('')}
        >
          {aiInsightsError}
        </Alert>
      )}

      {/* Summary Cards */}
      {((!sessionsError && !isLoading) || sessions.length > 0) && <Grid container spacing={3} mb={4}>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Box display="flex" alignItems="center" gap={2}>
                <Balance color="primary" sx={{ fontSize: 40 }} />
                <Box>
                  <Typography variant="h4" fontWeight="bold">{sessions?.length || 0}</Typography>
                  <Typography variant="body2" color="text.secondary">Total Sessions</Typography>
                </Box>
              </Box>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Box display="flex" alignItems="center" gap={2}>
                <PlayArrow color="warning" sx={{ fontSize: 40 }} />
                <Box>
                  <Typography variant="h4" fontWeight="bold">
                    {sessions?.filter((s: CalibrationSession) => s.status === 'in_progress').length || 0}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">In Progress</Typography>
                </Box>
              </Box>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Box display="flex" alignItems="center" gap={2}>
                <CheckCircle color="success" sx={{ fontSize: 40 }} />
                <Box>
                  <Typography variant="h4" fontWeight="bold">
                    {completedSessions.length}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">Completed</Typography>
                </Box>
              </Box>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Box display="flex" alignItems="center" gap={2}>
                <Assessment color="info" sx={{ fontSize: 40 }} />
                <Box>
                  <Typography variant="h4" fontWeight="bold">
                    {sessions?.reduce((sum: number, s: CalibrationSession) => sum + (s.reviewsUnderCalibration?.length || 0), 0) || 0}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">Reviews in sessions</Typography>
                </Box>
              </Box>
            </CardContent>
          </Card>
        </Grid>
      </Grid>}

      {/* Active Sessions */}
      {activeSessions.length > 0 && (
        <>
          <Typography variant="h6" fontWeight="bold" mb={2}>Active Sessions</Typography>
          <Grid container spacing={3} mb={4}>
            {activeSessions.map((session: CalibrationSession) => (
              <Grid size={{ xs: 12, md: 6 }} key={session._id}>
                <Card>
                  <CardContent>
                    <Box display="flex" justifyContent="space-between" alignItems="start" mb={2}>
                      <Box>
                        <Typography variant="h6">{session.title}</Typography>
                        <Chip 
                          size="small" 
                          label={session.status}
                          color={getStatusColor(session.status)}
                          sx={{ mt: 0.5 }}
                        />
                      </Box>
                      <Typography variant="caption" color="text.secondary">
                        {session.reviewsUnderCalibration?.length || 0} reviews
                      </Typography>
                    </Box>

                    {session.status === 'in_progress' && (
                      <Box mb={2}>
                        <Typography variant="body2" color="text.secondary" gutterBottom>
                          Progress
                        </Typography>
                        <LinearProgress 
                          variant="determinate" 
                          value={
                            session.reviewsUnderCalibration?.length > 0 
                              ? (session.reviewsUnderCalibration.filter((r: CalibrationReview) => r.decision !== 'pending_review').length / session.reviewsUnderCalibration.length) * 100
                              : 0
                          }
                          sx={{ height: 8, borderRadius: 1 }}
                        />
                        <Typography variant="caption">
                          {session.reviewsUnderCalibration?.filter((r: CalibrationReview) => r.decision !== 'pending_review').length || 0} of {session.reviewsUnderCalibration?.length || 0} reviewed
                        </Typography>
                      </Box>
                    )}

                    {/* Distribution Preview */}
                    {session.actualDistribution && (
                      <Box mb={2}>
                        <Typography variant="body2" color="text.secondary" gutterBottom>
                          Rating Distribution
                        </Typography>
                        <Box display="flex" gap={1}>
                          <Tooltip title={`Exceeds: ${session.actualDistribution.exceeds}%`}>
                            <Box sx={{ width: `${session.actualDistribution.exceeds}%`, minWidth: 20, height: 20, bgcolor: 'success.main', borderRadius: 1 }} />
                          </Tooltip>
                          <Tooltip title={`Meets+: ${session.actualDistribution.meets_plus}%`}>
                            <Box sx={{ width: `${session.actualDistribution.meets_plus}%`, minWidth: 20, height: 20, bgcolor: 'info.main', borderRadius: 1 }} />
                          </Tooltip>
                          <Tooltip title={`Meets: ${session.actualDistribution.meets}%`}>
                            <Box sx={{ width: `${session.actualDistribution.meets}%`, minWidth: 20, height: 20, bgcolor: 'primary.main', borderRadius: 1 }} />
                          </Tooltip>
                          <Tooltip title={`Developing: ${session.actualDistribution.developing}%`}>
                            <Box sx={{ width: `${session.actualDistribution.developing}%`, minWidth: 20, height: 20, bgcolor: 'warning.main', borderRadius: 1 }} />
                          </Tooltip>
                          <Tooltip title={`Needs Improvement: ${session.actualDistribution.needs_improvement}%`}>
                            <Box sx={{ width: `${session.actualDistribution.needs_improvement}%`, minWidth: 20, height: 20, bgcolor: 'error.main', borderRadius: 1 }} />
                          </Tooltip>
                        </Box>
                      </Box>
                    )}

                    <Box display="flex" gap={1} flexWrap="wrap">
                      {session.status === 'scheduled' && (
                        <Button
                          size="small"
                          variant="contained"
                          startIcon={<PlayArrow />}
                          onClick={() => handleStartSession(session._id)}
                        >
                          Start
                        </Button>
                      )}
                      {session.status === 'in_progress' && (
                        <>
                          <Button
                            size="small"
                            variant="outlined"
                            onClick={() => setSelectedSession(session)}
                          >
                            Continue
                          </Button>
                          <Button
                            size="small"
                            variant="outlined"
                            startIcon={aiInsightsLoading === session._id ? <BusyMark size={16} /> : <Insights />}
                            onClick={() => void handleGenerateInsights(session._id)}
                            disabled={Boolean(aiInsightsLoading)}
                          >
                            {aiInsightsLoading === session._id ? 'Generating' : 'AI Insights'}
                          </Button>
                          <Button
                            size="small"
                            variant="contained"
                            color="success"
                            startIcon={<CheckCircle />}
                            onClick={() => handleCompleteSession(session._id)}
                          >
                            Complete
                          </Button>
                        </>
                      )}
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
            ))}
          </Grid>
        </>
      )}

      {/* Completed Sessions */}
      {completedSessions.length > 0 && (
        <>
          <Typography variant="h6" fontWeight="bold" mb={2}>Completed Sessions</Typography>
          <Card>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Session</TableCell>
                  <TableCell align="center">Reviews</TableCell>
                  <TableCell align="center">Adjusted</TableCell>
                  <TableCell align="center">Avg Original</TableCell>
                  <TableCell align="center">Avg Calibrated</TableCell>
                  <TableCell align="center">Completed</TableCell>
                  <TableCell>Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {completedSessions.map((session: CalibrationSession) => (
                  <TableRow key={session._id}>
                    <TableCell>
                      <Typography variant="subtitle2">{session.title}</Typography>
                    </TableCell>
                    <TableCell align="center">{session.summary?.totalReviews || 0}</TableCell>
                    <TableCell align="center">
                      <Chip 
                        size="small" 
                        label={session.summary?.reviewsAdjusted || 0}
                        color={session.summary?.reviewsAdjusted > 0 ? 'warning' : 'default'}
                      />
                    </TableCell>
                    <TableCell align="center">
                      {session.summary?.averageOriginalRating?.toFixed(1) || '-'}
                    </TableCell>
                    <TableCell align="center">
                      <Box display="flex" alignItems="center" justifyContent="center" gap={0.5}>
                        {session.summary?.averageCalibratedRating?.toFixed(1) || '-'}
                        {session.summary?.averageCalibratedRating > session.summary?.averageOriginalRating ? (
                          <TrendingUp fontSize="small" color="success" />
                        ) : session.summary?.averageCalibratedRating < session.summary?.averageOriginalRating ? (
                          <TrendingDown fontSize="small" color="error" />
                        ) : null}
                      </Box>
                    </TableCell>
                    <TableCell align="center">
                      {session.completedAt ? new Date(session.completedAt).toLocaleDateString() : '-'}
                    </TableCell>
                    <TableCell>
                      <Button size="small" onClick={() => setSelectedSession(session)}>
                        View Report
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      )}

      {!sessionsError && !isLoading && sessions?.length === 0 && (
        <Alert severity="info">
          No calibration sessions yet. Create one from an active review cycle to start calibrating ratings.
        </Alert>
      )}

      {/* Create Session Dialog */}
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} maxWidth="sm" fullWidth aria-labelledby="create-calibration-title">
        <DialogTitle id="create-calibration-title">Create Calibration Session</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {cyclesError && <Alert severity="error" aria-busy={retryingCycles} sx={{ mb: 2 }} action={<Button color="inherit" disabled={retryingCycles} onClick={() => void retryCycles()}>{retryingCycles ? 'Retrying…' : 'Retry cycles'}</Button>}>Could not load review cycles. Your session details are still available. Try again before creating a session.</Alert>}
          {cyclesLoading && <BusyMark size={24} aria-label="Loading review cycles" />}
          {!cyclesError && !cyclesLoading && !cycles.some(cycle => cycle.status !== 'closed') && <Alert severity="info" sx={{ mb: 2 }}>No active review cycles are available for calibration.</Alert>}
          <Box display="flex" flexDirection="column" gap={2} mt={1}>
            <TextField
              select
              label="Review Cycle"
              value={newSession.reviewCycleId}
              onChange={(e) => setNewSession({ ...newSession, reviewCycleId: e.target.value })}
              fullWidth
              disabled={Boolean(cyclesError) || cyclesLoading || retryingCycles}
              SelectProps={{ native: true }}
            >
              <option value="">Select review cycle</option>
              {cycles?.filter((c: CycleSummary) => c.status !== 'closed').map((cycle: CycleSummary) => (
                <option key={cycle._id} value={cycle._id}>
                  {cycle.title} ({cycle.status})
                </option>
              ))}
            </TextField>
            <TextField
              label="Session Title (optional)"
              value={newSession.title}
              onChange={(e) => setNewSession({ ...newSession, title: e.target.value })}
              fullWidth
              placeholder="Leave blank to auto-generate"
            />
            <TextField
              type="datetime-local"
              label="Scheduled Date"
              value={newSession.scheduledDate}
              onChange={(e) => setNewSession({ ...newSession, scheduledDate: e.target.value })}
              fullWidth
              InputLabelProps={{ shrink: true }}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button 
            onClick={handleCreateSession} 
            variant="contained"
            disabled={!newSession.reviewCycleId || Boolean(cyclesError) || cyclesLoading || retryingCycles}
          >
            Create
          </Button>
        </DialogActions>
      </Dialog>

      {/* Session Details Dialog */}
      <Dialog 
        open={!!selectedSession} 
        onClose={() => setSelectedSession(null)} 
        maxWidth="lg" 
        fullWidth
      >
        {selectedSession && (
          <>
            <DialogTitle>
              <Box display="flex" justifyContent="space-between" alignItems="center">
                <Typography variant="h6">{selectedSession.title}</Typography>
                <Chip 
                  label={selectedSession.status}
                  color={getStatusColor(selectedSession.status)}
                />
              </Box>
            </DialogTitle>
            <DialogContent>
              {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
              {/* Summary */}
              {selectedSession.summary && (
                <Box mb={3}>
                  <Typography variant="subtitle2" gutterBottom>Summary</Typography>
                  <Grid container spacing={2}>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <Card variant="outlined">
                        <CardContent sx={{ textAlign: 'center', py: 1 }}>
                          <Typography variant="h5">{selectedSession.summary.totalReviews}</Typography>
                          <Typography variant="caption">Total Reviews</Typography>
                        </CardContent>
                      </Card>
                    </Grid>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <Card variant="outlined">
                        <CardContent sx={{ textAlign: 'center', py: 1 }}>
                          <Typography variant="h5">{selectedSession.summary.reviewsAdjusted}</Typography>
                          <Typography variant="caption">Adjusted</Typography>
                        </CardContent>
                      </Card>
                    </Grid>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <Card variant="outlined">
                        <CardContent sx={{ textAlign: 'center', py: 1 }}>
                          <Typography variant="h5">{selectedSession.summary.averageOriginalRating?.toFixed(1) || '-'}</Typography>
                          <Typography variant="caption">Avg Original</Typography>
                        </CardContent>
                      </Card>
                    </Grid>
                    <Grid size={{ xs: 6, md: 3 }}>
                      <Card variant="outlined">
                        <CardContent sx={{ textAlign: 'center', py: 1 }}>
                          <Typography variant="h5">{selectedSession.summary.averageCalibratedRating?.toFixed(1) || '-'}</Typography>
                          <Typography variant="caption">Avg Calibrated</Typography>
                        </CardContent>
                      </Card>
                    </Grid>
                  </Grid>
                </Box>
              )}

              {/* AI Insights */}
              {selectedSession.aiInsights && (
                <Box mb={3}>
                  <Typography variant="subtitle2" gutterBottom>AI Insights</Typography>
                  <Alert severity="info" sx={{ mb: 2 }}>
                    {selectedSession.aiInsights.ratingDistributionAnalysis}
                  </Alert>
                  {selectedSession.aiInsights.potentialBiasFlags?.length > 0 && (
                    <Alert severity="warning">
                      <Typography variant="subtitle2">Potential Bias Detected:</Typography>
                      {selectedSession.aiInsights.potentialBiasFlags.map((flag: { type: string; description: string }, idx: number) => (
                        <Typography key={idx} variant="body2">• {flag.type}: {flag.description}</Typography>
                      ))}
                    </Alert>
                  )}
                </Box>
              )}

              {/* Reviews Table */}
              <Typography variant="subtitle2" gutterBottom>Reviews Under Calibration</Typography>
              <Box sx={{ maxHeight: 400, overflow: 'auto' }}>
                <Table size="small" stickyHeader>
                  <TableHead>
                    <TableRow>
                      <TableCell>Employee</TableCell>
                      <TableCell align="center">Self Rating</TableCell>
                      <TableCell align="center">Manager Rating</TableCell>
                      <TableCell align="center">Calibrated</TableCell>
                      <TableCell>Bucket</TableCell>
                      <TableCell>Decision</TableCell>
                      {selectedSession.status === 'in_progress' && <TableCell>Review</TableCell>}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {selectedSession.reviewsUnderCalibration?.map((review: CalibrationReview, idx: number) => (
                      <TableRow key={idx}>
                        <TableCell>{review.employeeName || review.employeeId}</TableCell>
                        <TableCell align="center">{review.originalSelfRating || '-'}</TableCell>
                        <TableCell align="center">{review.originalManagerRating || '-'}</TableCell>
                        <TableCell align="center">
                          <Typography fontWeight={review.calibratedRating !== review.originalManagerRating ? 'bold' : 'normal'}>
                            {review.calibratedRating || '-'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          {review.performanceBucket && (
                            <Chip 
                              size="small" 
                              label={review.performanceBucket.replace('_', ' ')}
                              color={
                                review.performanceBucket === 'exceeds' ? 'success' :
                                review.performanceBucket === 'needs_improvement' ? 'error' :
                                'default'
                              }
                            />
                          )}
                        </TableCell>
                        <TableCell>
                          <Chip 
                            size="small" 
                            label={review.decision}
                            color={
                              review.decision === 'approved' ? 'success' :
                              review.decision === 'adjusted' ? 'warning' :
                              'default'
                            }
                          />
                        </TableCell>
                        {selectedSession.status === 'in_progress' && <TableCell><Button size="small" onClick={() => {
                          setError(''); setDecisionForm({ rating: String(review.calibratedRating ?? review.originalManagerRating ?? 3), notes: review.calibrationNotes || '' });
                          setEditingReview({ index: idx, name: review.employeeName || review.employeeId, originalRating: review.originalManagerRating });
                        }}>Review rating</Button></TableCell>}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setSelectedSession(null)}>Close</Button>
              {selectedSession.status === 'in_progress' && <Button variant="contained" onClick={() => void handleCompleteSession(selectedSession._id)}>Complete calibration</Button>}
              {selectedSession.status === 'completed' && (
                <Button 
                  variant="outlined"
                  onClick={async () => {
                    try {
                      const res = await api.get(`/calibration/${selectedSession._id}/export`);
                      const report = res.data.data;
                      const employeeNames = new Map(selectedSession.reviewsUnderCalibration.map(review => [String(review.employeeId), review.employeeName]));
                      downloadResultsCsv([['Employee', 'Employee ID', 'Original rating', 'Calibrated rating', 'Decision', 'Notes'],
                        ...report.reviews.map((review: ExportReview) => [employeeNames.get(String(review.employeeId)) || 'Name unavailable', review.employeeId,
                          String(review.originalRating ?? ''), String(review.calibratedRating ?? ''), review.decision, review.notes || ''])], `calibration-${selectedSession._id}.csv`);
                    } catch (requestError) { setError(getApiErrorMessage(requestError, 'Could not export this calibration report.')); }
                  }}
                >
                  Export Report
                </Button>
              )}
            </DialogActions>
          </>
        )}
      </Dialog>
      <Dialog open={Boolean(editingReview)} onClose={() => !saving && setEditingReview(null)} fullWidth maxWidth="sm" aria-labelledby="calibration-decision-title">
        <DialogTitle id="calibration-decision-title">Review rating: {editingReview?.name}</DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <Typography sx={{ mb: 2 }}>Manager rating: {editingReview?.originalRating}. Keep this rating to approve it, or record an adjusted rating with a reason.</Typography>
          <TextField fullWidth type="number" label="Calibrated rating" value={decisionForm.rating} onChange={(event) => setDecisionForm((current) => ({ ...current, rating: event.target.value }))} sx={{ mb: 2 }} />
          <TextField fullWidth multiline minRows={3} label="Calibration reason" value={decisionForm.notes} onChange={(event) => setDecisionForm((current) => ({ ...current, notes: event.target.value }))} helperText="Required when changing the manager rating; use at least 10 characters." />
        </DialogContent>
        <DialogActions><Button disabled={saving} onClick={() => setEditingReview(null)}>Cancel</Button><Button variant="contained" disabled={saving || !decisionForm.rating || !Number.isFinite(Number(decisionForm.rating)) || (Number(decisionForm.rating) !== editingReview?.originalRating && decisionForm.notes.trim().length < 10)} onClick={() => void saveDecision()}>{saving ? 'Saving…' : 'Save decision'}</Button></DialogActions>
      </Dialog>
    </Box>
  );
}






