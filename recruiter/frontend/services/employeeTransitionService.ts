import { apiRequest } from "./apiConfig";
import type { OnboardingWorkflowItem } from "./onboardingService";

// Exits, retirements, promotions and transfers of employees, and the step from
// an accepted offer to onboarding. Mirrors backend/routes/employeeTransitions.js.

export type EmployeeProcessType = "exit" | "retirement" | "promotion" | "transfer";
export type ExitType = "resignation" | "dismissal" | "redundancy" | "end_of_contract" | "death" | "other" | "retirement";
export type AssetStatus = "outstanding" | "returned" | "written_off";
export type OfferStatus = "none" | "sent" | "accepted" | "declined";

export const EMPLOYEE_PROCESSES: EmployeeProcessType[] = ["exit", "retirement", "promotion", "transfer"];

export const PROCESS_LABELS: Record<string, string> = {
  onboarding: "Onboarding",
  exit: "Exit",
  retirement: "Retirement",
  promotion: "Promotion",
  transfer: "Transfer",
};

export const EXIT_TYPE_LABELS: Record<ExitType, string> = {
  resignation: "Resignation",
  dismissal: "Dismissal",
  redundancy: "Redundancy",
  end_of_contract: "End of contract",
  death: "Death in service",
  retirement: "Retirement",
  other: "Other",
};

export interface TransitionAccess { canManage: boolean; canRequest: boolean; pay?: "none" | "team" | "all" }
export interface CurrentPay { amount: number | null; currency: string }

export interface EligibleEmployee {
  userId: string;
  name: string;
  email: string;
  employeeId?: string;
  designation?: string;
  departmentId?: string;
  departmentName?: string;
  managerId?: string;
  managerName?: string;
  teams?: Array<{ id: string; name: string }>;
}

export interface TransitionTeam { id: string; name: string; departmentId?: string; managerId?: string; managerName?: string }
export interface EmployeeOptions {
  employees: EligibleEmployee[];
  teams: TransitionTeam[];
  departments: Array<{ id: string; name: string }>;
}

export interface TransitionAsset { name: string; reference?: string; status: AssetStatus; notes?: string; settledAt?: string }

export interface Position { designation?: string; departmentName?: string; teamName?: string; managerName?: string }

export interface EmployeeChange {
  _id: string;
  processType: EmployeeProcessType;
  status: string;
  title?: string;
  notes?: string;
  subject: { name: string; email: string; employeeId?: string; snapshot?: Position & { joinedAt?: string } };
  exitDetails?: {
    exitType?: ExitType; reason?: string; finalWorkingDay?: string;
    forwardingEmail?: string; forwardingPhone?: string; forwardingAddress?: string;
  };
  assets?: TransitionAsset[];
  positionChange?: {
    current?: Position; reason?: string; effectiveAt?: string;
    proposed?: Position & { changesTitle?: boolean; changesTeam?: boolean };
  };
  /** Amounts only for people with pay access. Others learn that pay is part of the request. */
  pay?: {
    hidden?: boolean; status: "pending" | "sent" | "failed" | "cancelled"; lastError?: string;
    current?: number; proposed?: number; currency?: string;
    inPayroll?: { status: string; effectiveDate?: string; processedAt?: string | null; problem?: string } | null;
  };
  decision?: { status: "pending" | "approved" | "rejected"; decidedAt?: string; notes?: string; soleApprover?: boolean };
  identityAction?: { status?: string; effectiveAt?: string; completedAt?: string; lastError?: string };
  workflowItems?: OnboardingWorkflowItem[];
  events?: Array<{ _id: string; action: string; actorName?: string; actorEmail?: string; actorType?: string; createdAt: string }>;
  can?: { decide: boolean; manage: boolean; cancel: boolean };
  requestedByName?: string;
  decidedByName?: string;
  createdAt: string;
  completedAt?: string;
}

export interface NewEmployeeChange {
  processType: EmployeeProcessType;
  employeeId: string;
  reason?: string;
  notes?: string;
  exitType?: string;
  finalWorkingDay?: string;
  forwardingEmail?: string;
  forwardingPhone?: string;
  forwardingAddress?: string;
  assets?: TransitionAsset[];
  designation?: string;
  teamId?: string;
  effectiveAt?: string;
  proposedSalary?: string;
}

export interface NewHire {
  _id: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  position?: string;
  offer?: { status?: OfferStatus; startDate?: string; decidedAt?: string };
  jobAppliedFor?: { title?: string; department?: string } | null;
  onboarding?: { id: string; status: string } | null;
}

export class TransitionError extends Error {
  code?: string;
  transitionId?: string;
}

async function call<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T & { warning?: string }> {
  const response = await apiRequest(`/api/people-transitions${path}`, {
    method: options.method || "GET",
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new TransitionError(result.msg || "Something went wrong. Please try again.");
    error.code = result.code;
    error.transitionId = result.transitionId;
    throw error;
  }
  return result;
}

const change = (id: string, action: string, body: unknown, method = "POST") =>
  call<{ data: EmployeeChange }>(`/employee-changes/${id}/${action}`, { method, body });

export const getTransitionAccess = async () => (await call<{ data: TransitionAccess }>("/access")).data;
export const getCurrentPay = async (employeeId: string) => (await call<{ data: CurrentPay | null }>(`/employees/${encodeURIComponent(employeeId)}/pay`)).data;
export const getEmployeeOptions = async () => (await call<{ data: EmployeeOptions }>("/employees")).data;

export async function getNewHires({ search = "", includeStarted = false } = {}) {
  const query = new URLSearchParams({ includeStarted: String(includeStarted) });
  if (search.trim()) query.set("search", search.trim());
  return (await call<{ data: NewHire[] }>(`/new-hires?${query}`)).data;
}

export async function getEmployeeChanges({ processType, status }: { processType?: string; status?: string } = {}) {
  const query = new URLSearchParams();
  if (processType) query.set("processType", processType);
  if (status) query.set("status", status);
  return (await call<{ data: EmployeeChange[] }>(`/employee-changes?${query}`)).data;
}

export const getEmployeeChange = async (id: string) => (await call<{ data: EmployeeChange }>(`/employee-changes/${id}`)).data;
export const requestEmployeeChange = async (body: NewEmployeeChange) =>
  (await call<{ data: EmployeeChange }>("/employee-changes", { method: "POST", body })).data;
export const decideEmployeeChange = (id: string, decision: "approve" | "reject", notes = "") => change(id, "decision", { decision, notes });
export const updateEmployeeAssets = (id: string, assets: TransitionAsset[]) => change(id, "assets", { assets }, "PUT");
export const retryEmployeeChange = (id: string) => change(id, "retry", {});
export const cancelEmployeeChange = (id: string, reason: string) => change(id, "cancel", { reason });

export const resendInvitation = async (id: string) =>
  (await call<{ data: { url: string; emailed: boolean; expiresAt?: string } }>(`/${id}/invitation`, { method: "POST", body: {} })).data;

export const activateEmployee = (id: string, employment: Record<string, string>) =>
  call<{ data: unknown; integration?: { activationEmailSent?: boolean | null } }>(`/${id}/identity-actions/provision`, { method: "POST", body: { employment } });

export const recordOffer = async (candidateId: string, body: { status: Exclude<OfferStatus, "none">; startDate?: string }) =>
  (await call<{ data: { offer: NewHire["offer"]; status: string; onboardingId: string | null; emailed: boolean | null; waitingForHr: boolean } }>(
    `/candidates/${candidateId}/offer`, { method: "POST", body },
  )).data;

/** Opens an uploaded onboarding file. Each opening is recorded. */
export async function openFormFile(formId: string, fieldKey: string, index: number) {
  const response = await apiRequest(`/api/people-transitions/form-submissions/${formId}/files/${encodeURIComponent(fieldKey)}/${index}`);
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.msg || "The file could not be opened.");
  }
  return response.blob();
}

export const formatMoney = (amount?: number | null, currency = "") => amount == null ? "Not recorded"
  : `${currency} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();

/** Dates picked on a form are days, not moments, so they read the same everywhere. */
export function formatDay(value?: string) {
  if (!value) return "Not given";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not given" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
