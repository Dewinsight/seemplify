'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAppraisal, useUserContext } from '@/lib/hooks';
import api from '@/lib/api';
import LinkedCompetencyAssessmentPanel from '@/components/competency/assessment/LinkedCompetencyAssessmentPanel';
import {
  Box,
  Typography,
  Button,
  Paper,
  Alert,

  Chip,
  Rating,
  TextField,
  Divider,
  Card,
  CardContent
} from '@mui/material';
import { ArrowBack, CheckCircle, SmartToy, Person, Star, TrendingUp } from '@/components/SeemplifyMuiIcons';
import { BusyMark } from '@/components/BusyMark';
import ScorecardNotice, { type ScorecardSource } from '@/components/appraisals/ScorecardNotice';

interface AIRatingSuggestion {
    suggestedRating: number;
    ratingJustification: string;
}

function getApiErrorMessage(error: unknown, fallback: string) {
    const candidate = error as { message?: string; response?: { data?: { error?: string; message?: string } } };
    return candidate.response?.data?.error || candidate.response?.data?.message || candidate.message || fallback;
}

function normalizeIdentityEmail(value?: string | null) {
    if (!value || typeof value !== 'string') return null;
    return value.trim().toLowerCase();
}

export default function FinalReviewPage() {
    const params = useParams();
    const router = useRouter();
    const appraisalId = params.appraisalId as string;

    const { appraisal, isLoading, mutate } = useAppraisal(appraisalId);
    const { user, isHRAdmin } = useUserContext();
    const aiAssistEnabled = appraisal?.cycleId?.settings?.enableAiAssist !== false;

    const [aiLoading, setAiLoading] = useState(false);
    const [aiSuggestion, setAiSuggestion] = useState<AIRatingSuggestion | null>(null);
    const [aiSuggestionError, setAiSuggestionError] = useState('');

    const [evidenceScore, setEvidenceScore] = useState<number | null>(null);
    const [scoreError, setScoreError] = useState('');
    const [scorecard, setScorecard] = useState<ScorecardSource | null>(null);
    const [evidenceLoaded, setEvidenceLoaded] = useState(false);
    useEffect(() => {
      let active = true;
      api.get(`/appraisals/${appraisalId}/scoring`).then(response => {
        const score = response.data?.data?.suggestedRating;
        if (active) {
          if (response.data?.success === true && (score === null || (typeof score === 'number' && Number.isFinite(score)))) {
            // Native role levels stay separate from the human 1–5 decision.
            // A successful null score means no calculated rating, not a failed request.
            setEvidenceScore(score);
            setScorecard(response.data?.data?.scorecard || null);
            setScoreError('');
            setEvidenceLoaded(true);
          }
          else setScoreError('The calculated evidence rating is unavailable. Refresh before finalizing.');
        }
      }).catch(() => { if (active) setScoreError('Evidence score could not be loaded. Refresh before finalizing.'); });
      return () => { active = false; };
    }, [appraisalId]);
    const [finalRating, setFinalRating] = useState<number>(3);
    const [finalRatingTouched, setFinalRatingTouched] = useState(false);
    const [justification, setJustification] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [blockingAssessmentId, setBlockingAssessmentId] = useState<string | null>(null);

    const isAssignedManager = useMemo(() => {
        if (!appraisal || !user) return false;
        const identityUser = user as { id?: string; sub?: string; email?: string };
        const requesterIds = Array.from(
            new Set(
                [identityUser?.id, identityUser?.sub]
                    .filter(Boolean)
                    .map((value) => String(value))
            )
        );
        const requesterEmail = normalizeIdentityEmail(identityUser?.email);
        const managerUserId = appraisal.manager?.userId ? String(appraisal.manager.userId) : null;
        const managerEmail = normalizeIdentityEmail(appraisal.manager?.email);

        return Boolean(
            (managerUserId && requesterIds.includes(managerUserId)) ||
            (managerEmail && requesterEmail && managerEmail === requesterEmail)
        );
    }, [appraisal, user]);
    const isEmployee = appraisal?.viewerCapabilities?.isEmployee ?? Boolean(
        [user?.id, user?.sub, user?.userId].filter(Boolean).map(String).includes(String(appraisal?.employee?.userId)) ||
        (user?.email && appraisal?.employee?.email && normalizeIdentityEmail(user.email) === normalizeIdentityEmail(appraisal.employee.email))
    );
    const hasManagerAccess = appraisal?.viewerCapabilities?.canManage ?? (!isEmployee && (isAssignedManager || isHRAdmin));
    const overridingEvidence = evidenceScore !== null && Math.abs(Math.round(finalRating * 10) / 10 - evidenceScore) >= 0.05;

    const selfRating = appraisal?.selfAssessment?.overallSelfRating;
    const managerRating = appraisal?.managerReview?.overallManagerRating;
    const canFinalize = appraisal?.status === 'final_review_pending';
    const needsCalibration = appraisal?.status === 'calibration_pending' || appraisal?.status === 'calibration_in_progress';

    const fetchAiSuggestion = async () => {
        if (!aiAssistEnabled || !canFinalize || !hasManagerAccess) return;
        setAiLoading(true);
        setAiSuggestionError('');
        try {
            const res = await api.post(`/appraisals/${appraisalId}/ai-rating-suggestion`);
            const suggestion = res.data?.data?.aiSuggestion || res.data?.aiSuggestion;
            if (!res.data?.success || !suggestion || suggestion.success === false || suggestion.error) {
                throw new Error(
                    suggestion?.error
                    || suggestion?.message
                    || res.data?.error
                    || 'The AI rating suggestion returned an inconclusive result.'
                );
            }
            setAiSuggestion(suggestion);
        } catch (e) {
            console.error('Failed to fetch AI suggestion', e);
            setAiSuggestion(null);
            setAiSuggestionError(getApiErrorMessage(e, 'The AI rating suggestion could not be generated.'));
        } finally {
            setAiLoading(false);
        }
    };

    // Initialize default rating once data is available
    useEffect(() => {
        if (!appraisal) return;
        if (finalRatingTouched) return;
        const suggested = appraisal.calibration?.calibratedRating ?? evidenceScore ?? managerRating ?? 3;
        setFinalRating(suggested);
    }, [appraisal, evidenceScore, managerRating, finalRatingTouched]);

    // If there's a notable mismatch, auto-fetch AI arbitration.
    useEffect(() => {
        if (!appraisal) return;
        if (!aiAssistEnabled || !canFinalize || !hasManagerAccess) return;
        if (aiSuggestion) return;
        const hasDispute = !!appraisal.flags?.hasDispute;
        const hasGap = !!(selfRating && managerRating && Math.abs(selfRating - managerRating) >= 2);
        if ((hasDispute || hasGap) && !aiLoading) {
            fetchAiSuggestion();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [appraisal, aiAssistEnabled, aiSuggestion, selfRating, managerRating, canFinalize, hasManagerAccess]);

    return (
        <Box>
            <Button startIcon={<ArrowBack />} onClick={() => router.push(`/appraisals/${appraisalId}`)} sx={{ mb: 2 }}>
                Back to Appraisal
            </Button>

            <Paper sx={{ p: { xs: 2, sm: 4 }, '& .MuiButton-root': { minHeight: 44 } }}>
                <Typography variant="h5" fontWeight={700} gutterBottom>
                    Final Review
                </Typography>

                {isLoading && (
                    <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                        <BusyMark />
                    </Box>
                )}

                {!isLoading && !appraisal && (
                    <Alert severity="error">Appraisal not found</Alert>
                )}

                {!isLoading && appraisal && !hasManagerAccess && (
                    <Alert severity="error">Only an authorized appraiser can access final review.</Alert>
                )}

                {!isLoading && appraisal && hasManagerAccess && (
                    <>
                        {needsCalibration && (
                            <Alert severity="warning" sx={{ mb: 3 }}>
                                Calibration is still in progress. Complete calibration before finalizing this appraisal.
                                <Box sx={{ mt: 1 }}>
                                    <Button
                                        size="small"
                                        variant="outlined"
                                        startIcon={<TrendingUp />}
                                        onClick={() => router.push(`/appraisals/${appraisalId}/calibration`)}
                                    >
                                        Open Calibration
                                    </Button>
                                </Box>
                            </Alert>
                        )}

                        {!canFinalize && !needsCalibration && (
                            <Alert severity="warning" sx={{ mb: 3 }}>
                                This appraisal is not marked as Final Review Pending (current status: {appraisal.status}).
                            </Alert>
                        )}

                        <Alert severity="info" sx={{ mb: 3 }}>
                            {aiAssistEnabled
                                ? 'Use this step to finalize the overall rating. AI can recommend a rating, but the final decision is yours.'
                                : 'Use this step to finalize the overall rating. AI assistance is disabled for this cycle.'}
                        </Alert>

                        <Card sx={{ mb: 3, bgcolor: 'action.hover' }}>
                            <CardContent>
                                <Typography variant="subtitle1" fontWeight={700} gutterBottom>
                                    Rating Inputs
                                </Typography>
                                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center' }}>
                                    {selfRating ? (
                                        <Chip icon={<Person />} label={`Self: ${selfRating}/5`} />
                                    ) : (
                                        <Chip icon={<Person />} label="Self: N/A" variant="outlined" />
                                    )}
                                    {managerRating ? (
                                        <Chip icon={<Star />} label={`Manager: ${managerRating}/5`} />
                                    ) : (
                                        <Chip icon={<Star />} label="Manager: N/A" variant="outlined" />
                                    )}
                                    {selfRating && managerRating && Math.abs(selfRating - managerRating) >= 2 && (
                                        <Chip color="warning" label={`Gap: ${managerRating - selfRating > 0 ? '+' : ''}${managerRating - selfRating}`} />
                                    )}
                                </Box>
                            </CardContent>
                        </Card>

                        <Card sx={{ mb: 3, border: 1, borderColor: 'divider' }}>
                            <CardContent>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2 }}>
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                        <SmartToy color="secondary" />
                                        <Typography variant="subtitle1" fontWeight={700}>
                                            AI Recommendation
                                        </Typography>
                                    </Box>
                                    {!aiSuggestion && aiAssistEnabled && (
                                        <Button
                                            size="small"
                                            variant="outlined"
                                            startIcon={aiLoading ? <BusyMark size={16} /> : <SmartToy />}
                                            onClick={fetchAiSuggestion}
                                            disabled={aiLoading || !canFinalize}
                                        >
                                            Get AI Suggestion
                                        </Button>
                                    )}
                                </Box>

                                {aiSuggestion ? (
                                    <Box>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
                                            <Rating value={aiSuggestion.suggestedRating} readOnly size="large" />
                                            <Chip label={`${aiSuggestion.suggestedRating}/5`} color="secondary" />
                                        </Box>
                                        <Typography variant="body2" color="text.secondary">
                                            {aiSuggestion.ratingJustification}
                                        </Typography>
                                    </Box>
                                ) : aiSuggestionError ? (
                                    <Alert
                                        severity="error"
                                        action={(
                                            <Button color="inherit" size="small" href="/settings/ai">
                                                Review AI settings
                                            </Button>
                                        )}
                                    >
                                        <Typography variant="body2">{aiSuggestionError}</Typography>
                                        <Button
                                            size="small"
                                            color="inherit"
                                            onClick={() => void fetchAiSuggestion()}
                                            disabled={aiLoading || !canFinalize}
                                            sx={{ mt: 1 }}
                                        >
                                            Retry suggestion
                                        </Button>
                                    </Alert>
                                ) : (
                                    <Typography variant="body2" color="text.secondary">
                                        {aiAssistEnabled
                                            ? 'AI suggestion is optional. You can finalize without it.'
                                            : 'AI suggestion is unavailable because AI assistance is disabled for this cycle.'}
                                    </Typography>
                                )}
                            </CardContent>
                        </Card>

                        <LinkedCompetencyAssessmentPanel appraisalId={appraisalId} showCompletionHelp />
                        <Divider sx={{ my: 3 }} />

                        <Typography variant="subtitle1" fontWeight={700} gutterBottom>
                            Final Rating Decision
                        </Typography>

                        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
                            <Rating
                                value={finalRating}
                                disabled={!canFinalize || !evidenceLoaded}
                                onChange={(_, v) => {
                                    setFinalRatingTouched(true);
                                    setFinalRating(v || 3);
                                }}
                                size="large"
                            />
                            <Chip label={`${finalRating}/5`} color={finalRating >= 4 ? 'success' : finalRating >= 3 ? 'info' : 'warning'} />
                            {overridingEvidence && (
                                <Chip color="warning" label="Override evidence rating" />
                            )}
                        </Box>

                        {!evidenceLoaded && !scoreError && <Typography role="status">Loading calculated evidence rating…</Typography>}
                        {scoreError && <Alert severity="error">{scoreError}</Alert>}
                        <ScorecardNotice scorecard={scorecard} />
                        {evidenceScore !== null && <Typography>Calculated evidence rating: {evidenceScore}/5</Typography>}
                        {evidenceLoaded && evidenceScore === null && <Alert severity="info" sx={{ mb: 2 }}>No calculated 1–5 rating is available. Review the submitted evidence and any linked competency result, then choose the final rating. Competency levels remain separate.</Alert>}
                        <TextField
                            fullWidth
                            multiline
                            minRows={3}
                            label="Justification (required when overriding evidence rating)"
                            disabled={!canFinalize}
                            helperText={overridingEvidence ? 'At least 10 characters explaining the difference from the calculated evidence rating.' : 'Explain the final outcome.'}
                            error={overridingEvidence && justification.length > 0 && justification.trim().length < 10}
                            slotProps={{ htmlInput: { 'aria-required': overridingEvidence } }}
                            value={justification}
                            onChange={(e) => setJustification(e.target.value)}
                            sx={{ mb: 3 }}
                        />

                        <Box sx={{ mt: 3, display: 'flex', justifyContent: 'flex-end' }}>
                            <Button
                                variant="contained"
                                color="success"
                                startIcon={submitting ? <BusyMark size={18} /> : <CheckCircle />}
                                disabled={!canFinalize || !hasManagerAccess || !evidenceLoaded || submitting || !!scoreError || (overridingEvidence && justification.trim().length < 10)}
                                onClick={async () => {
                                    setSubmitError(null);
                                    setBlockingAssessmentId(null);
                                    setSubmitting(true);
                                    try {
                                        await api.post(`/appraisals/${appraisalId}/finalize`, {
                                            finalRating,
                                            justification: justification.trim() || undefined
                                        });
                                        mutate();
                                        router.push(`/appraisals/${appraisalId}/report`);
                                    } catch (e: unknown) {
                                        const axiosError = e as { response?: { data?: { error?: string; code?: string; assessmentId?: string } } };
                                        const failure = axiosError.response?.data;
                                        if (failure?.code === 'ROLE_ASSESSMENT_REQUIRED' && /^[a-f0-9]{24}$/i.test(failure.assessmentId || '')) setBlockingAssessmentId(failure.assessmentId!);
                                        setSubmitError(axiosError.response?.data?.error || 'Failed to finalize appraisal');
                                    } finally {
                                        setSubmitting(false);
                                    }
                                }}
                            >
                                Complete Appraisal
                            </Button>
                        </Box>
                        {submitError && (
                            <Alert severity="error" sx={{ mt: 2 }}>
                                {submitError}
                                {blockingAssessmentId && <Box sx={{ mt: 1 }}>
                                    <Button component="a" href={`/competency/assessments/${blockingAssessmentId}`} target="_blank" rel="noopener noreferrer" color="inherit" variant="outlined">Open linked role assessment (new tab)</Button>
                                    <Typography variant="body2" sx={{ mt: 1 }}>Finalise the assessment with the current reviewer feedback, then return here and complete the appraisal. Your rating and justification stay on this page.</Typography>
                                </Box>}
                            </Alert>
                        )}
                    </>
                )}
            </Paper>
        </Box>
    );
}
