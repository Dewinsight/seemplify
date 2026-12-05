import { expect, test, type Page } from '@playwright/test';
import { validateCycleDates } from '../lib/appraisal-cycle-dates';

// SS-7: every date problem shows at once, next to its field, in plain language,
// with a timeline; default and suggested dates save cleanly.

test.use({ locale: 'en-GB' });

const design = {
    version: 1,
    scoring: { goalsWeight: 40, competenciesWeight: 60 },
    stages: {},
    sections: [
        { id: 'goals', title: 'Goals', description: '', type: 'goals', respondent: 'both', required: true, scored: true, weight: 40, evidenceRequired: false, questions: [] },
        { id: 'competencies', title: 'Competencies', description: '', type: 'competencies', respondent: 'both', required: true, scored: true, weight: 60, evidenceRequired: false, questions: [] }
    ]
};

const customerCycle = {
    _id: 'cycle-1',
    name: 'Customer annual review',
    status: 'draft',
    cycleType: 'annual',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-12-31T00:00:00.000Z',
    okrWeight: 40,
    workflowDefinition: design,
    scope: { type: 'organization', targetIds: [] },
    phases: {
        selfAssessment: { startDate: '2026-12-15T00:00:00.000Z', endDate: '2026-12-31T00:00:00.000Z' },
        managerReview: { startDate: '2026-12-20T00:00:00.000Z', endDate: '2027-01-10T00:00:00.000Z' },
        calibration: { startDate: '2027-01-20T00:00:00.000Z', endDate: '2027-01-15T00:00:00.000Z' }
    },
    settings: {}
};

type Put = { periodStart: string; periodEnd: string; phases: Record<string, { startDate: string; endDate: string }> };

async function install(page: Page, putResponses: Array<{ status: number; body: unknown }> = []) {
    const puts: Put[] = [];
    await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'));
    await page.addInitScript(() => {
        localStorage.setItem('accessToken', 'cycle-date-qa');
    });
    await page.route('**/__mock-api/**', async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname.slice('/__mock-api'.length);
        const data = (value: unknown) => ({ success: true, data: value });
        const hr = { id: 'hr-1', sub: 'hr-1', name: 'Sam Rivera', email: 'sam@example.test' };
        let status = 200;
        let body: unknown = data([]);
        if (path === '/auth/me') body = { success: true, user: { ...hr, organizations: [{ id: 'org-1', name: 'QA Org', role: 'hr_admin' }] }, currentOrganizationId: 'org-1', currentOrganization: { id: 'org-1', name: 'QA Org' } };
        else if (path === '/user/context') body = data({ user: hr, role: { name: 'hr_admin', displayName: 'HR Admin', isManager: true, isHRAdmin: true }, organization: { id: 'org-1', name: 'QA Org' }, teams: [], stats: {}, features: { canonicalAppraisals: true } });
        else if (path === '/user/current-team') body = data({ currentTeam: null, availableTeams: [] });
        else if (path === '/appraisals/cycles/cycle-1' && request.method() === 'GET') body = data(customerCycle);
        else if (path === '/appraisals/cycles/cycle-1' && request.method() === 'PUT') {
            puts.push(request.postDataJSON());
            const next = putResponses.shift();
            if (next) { status = next.status; body = next.body; } else body = data(customerCycle);
        } else if (path === '/appraisals/colleague-roster') body = data({ employees: [], teams: [] });
        else if (path === '/notifications/count') body = data({ unread: 0, actionable: 0 });
        await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    });
    return puts;
}

test('shows every date problem at once next to its field, and suggested dates fix them', async ({ page }, testInfo) => {
    const puts = await install(page);
    await page.goto('/admin/appraisal-cycles/cycle-1/edit');

    const selfStart = page.getByLabel('Self-assessment starts');
    const managerStart = page.getByLabel('Manager review starts');
    const calibrationEnd = page.getByLabel('Calibration ends');
    await expect(selfStart).toHaveValue('2026-12-15');

    // All three problems are visible together, each attached to its own field.
    await expect(selfStart).toHaveAttribute('aria-invalid', 'true');
    await expect(managerStart).toHaveAttribute('aria-invalid', 'true');
    await expect(calibrationEnd).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('Review period ends')).toHaveAttribute('aria-invalid', 'false');
    const selfMessage = 'Self-assessment starts 15 Dec 2026, but the review period ends 31 Dec 2026. Start self-assessment on or after 1 Jan 2027.';
    await expect(page.getByText(selfMessage)).toBeVisible();
    await expect(selfStart).toHaveAccessibleDescription(selfMessage);
    await expect(managerStart).toHaveAccessibleDescription('Manager review starts 20 Dec 2026, but self-assessment runs until 31 Dec 2026. Steps cannot overlap. Start manager review on or after 1 Jan 2027.');
    await expect(calibrationEnd).toHaveAccessibleDescription('Calibration ends 15 Jan 2027, before it starts on 20 Jan 2027. End calibration on or after 20 Jan 2027.');
    await expect(page.getByText(/selfAssessment|managerReview|evaluation period/)).toHaveCount(0);

    // The timeline lists the period and every step in text, flagging the broken ones.
    const timeline = page.getByTestId('cycle-timeline');
    await expect(timeline.locator('[data-timeline-row="period"]')).toContainText('1 Jan 2026 to 31 Dec 2026');
    await expect(timeline.locator('[data-timeline-row="selfAssessment"]')).toContainText('Needs attention');
    await expect(timeline.locator('[data-timeline-row="managerReview"]')).toContainText('Needs attention');
    await expect(timeline.locator('[data-timeline-row="calibration"]')).toContainText('Needs attention');
    await expect(timeline.locator('[data-timeline-row="finalReview"]')).toContainText('Not scheduled');
    await page.screenshot({ path: testInfo.outputPath('cycle-dates-errors.png'), fullPage: true });

    // Saving with problems is blocked with a summary; nothing is sent.
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Fix 3 date problems before continuing. Each one is shown next to its date below.')).toBeVisible();
    expect(puts).toHaveLength(0);

    // Following the messages by hand works too: move self-assessment as suggested.
    await selfStart.fill('2027-01-01');
    await expect(page.getByText(selfMessage)).toHaveCount(0);

    await page.getByRole('button', { name: 'Use suggested dates' }).click();
    await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
    await expect(timeline.locator('[data-status="error"]')).toHaveCount(0);
    await expect(selfStart).toHaveValue('2027-01-01');
    await page.screenshot({ path: testInfo.outputPath('cycle-dates-fixed.png'), fullPage: true });

    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(validateCycleDates(puts[0])).toEqual([]);
});

test('server date errors render inline next to their field until the form changes', async ({ page }) => {
    const serverMessage = 'Final review starts 1 Feb 2027, but calibration runs until 3 Feb 2027. Steps cannot overlap. Start final review on or after 4 Feb 2027.';
    const puts = await install(page, [{
        status: 400,
        body: {
            success: false,
            error: serverMessage,
            errors: [serverMessage],
            fieldErrors: [{ field: 'phases.finalReview.startDate', code: 'STEP_OVERLAP', message: serverMessage, dates: {} }]
        }
    }]);
    await page.goto('/admin/appraisal-cycles/cycle-1/edit');
    await page.getByRole('button', { name: 'Use suggested dates' }).click();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => puts.length).toBe(1);

    const finalStart = page.getByLabel('Final review starts');
    await expect(finalStart).toHaveAttribute('aria-invalid', 'true');
    await expect(finalStart).toHaveAccessibleDescription(serverMessage);
    await expect(page.getByText('Fix 1 date problem before continuing. Each one is shown next to its date below.')).toBeVisible();

    await page.getByLabel('Final review ends').fill('2027-02-28');
    await expect(finalStart).toHaveAttribute('aria-invalid', 'false');
});

test('a new cycle starts with default dates that pass and can continue to the next step', async ({ page }, testInfo) => {
    await install(page);
    await page.goto('/admin/appraisal-cycles/new/edit');
    await expect(page.getByLabel('Review period starts')).toHaveValue('2025-11-20');
    await expect(page.getByLabel('Review period ends')).toHaveValue('2026-11-19');
    await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
    await expect(page.getByTestId('cycle-timeline').locator('[data-timeline-row="period"]')).toContainText('20 Nov 2025 to 19 Nov 2026');

    await page.getByRole('button', { name: 'Use suggested dates' }).click();
    await expect(page.getByLabel('Self-assessment starts')).toHaveValue('2026-11-20');
    await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('cycle-dates-new.png'), fullPage: true });

    await page.getByLabel('Cycle Name').fill('2026 annual review');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByText('Fix', { exact: false }).filter({ hasText: 'date problem' })).toHaveCount(0);
    await expect(page.getByLabel('Self-assessment starts')).toHaveCount(0);
});
