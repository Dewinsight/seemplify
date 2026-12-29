import { apiRequest } from "./apiConfig";

// Hiring needs: requests to hire, and the form each organization configures.
// Mirrors backend/routes/hiring.js.

export type FieldType = "short_text" | "long_text" | "number" | "currency" | "date" | "dropdown" | "multi_select" | "radio" | "checkbox" | "file" | "employee" | "department";
export type RequestStatus = "draft" | "in_review" | "changes_requested" | "approved" | "rejected" | "on_hold" | "job_open" | "filled" | "cancelled";

export interface FormField {
  id: string; type: FieldType; label: string; help?: string; placeholder?: string; required: boolean;
  options?: string[]; multiple?: boolean; currency?: string; range?: boolean; period?: "hourly" | "monthly" | "annually";
  validation: { minLength?: number; maxLength?: number; min?: number; max?: number; integer?: boolean; format?: "" | "email" | "phone" | "url"; notPast?: boolean; maxFiles?: number };
  /** The rest of Seemplify needs this one, so it cannot be removed. */
  critical?: boolean;
  /** Filled in by Seemplify when the request is sent. */
  automatic?: boolean;
}
export interface FormSection { id: string; title: string; description?: string; audience: "requester" | "hr"; fields: FormField[] }
export interface ApprovalStep { id: string; name: string; approver: "reviewers" | "line_manager" | "people"; people: string[] }
export interface FormDefinition { sections: FormSection[]; approvalSteps: ApprovalStep[] }
export interface FormVersion extends FormDefinition { version?: number; revision: number; status: string; note?: string; publishedAt?: string; publishedBy?: string; updatedAt?: string; updatedBy?: string }
export interface FormSettings {
  published: FormVersion; draft: FormVersion | null; usedFieldIds: string[];
  versions: Array<{ version: number; current: boolean; note?: string; publishedAt?: string; publishedBy?: string }>;
  events: Array<{ action: string; version?: number; changes: string[]; note?: string; actorName?: string; at: string }>;
}

export interface Named { id: string; name: string }
export interface HiringOptions {
  employees: Array<Named & { designation: string; departmentName: string }>;
  departments: Named[];
  me: (Named & { departmentId: string; departmentName: string }) | null;
}
export type Answer = string | number | boolean | string[] | Named | Named[] | { min?: number | string; max?: number | string } | null | undefined;
export type Answers = Record<string, Answer>;
export interface StoredFile { index: number; originalName: string; mimeType: string; bytes: number }

export interface HiringAccess { canRequest: boolean; canView: boolean; canReview: boolean; canManageForm: boolean; canCreateJobs: boolean }
export interface HiringRow { id: string; reference: string; status: RequestStatus; title?: string; departmentName?: string; openings?: number; priority?: string; requesterName?: string; submittedAt?: string; createdAt: string; waitingFor: string }
export interface HiringList { requests: HiringRow[]; total: number; page: number; pageSize: number; counts: { mine: number | null; review: number | null; all: number | null } }

export interface HiringRequest extends Omit<HiringRow, "requesterName" | "waitingFor"> {
  heldFrom?: RequestStatus; closedAt?: string; isMine: boolean; requester: { name: string; email: string };
  form: { version: number; sections: FormSection[] }; formUpdated: boolean;
  answers: Answers; hrAnswers?: Answers; files: Record<string, StoredFile[]>;
  approvals: Array<{ stepId: string; name: string; approver: string; people: string[]; status: string; decidedByName?: string; decidedAt?: string; ownRequest?: boolean; notes?: string }>;
  history: Array<{ action: string; detail?: string; notes?: string; actorName?: string; at: string }>;
  job: { id: string; title: string; status: string; openings: number; applicants: number; hired: number } | null;
  can: Record<"edit" | "remove" | "decide" | "decideOwn" | "editHr" | "createJob" | "openJob" | "cancel" | "hold" | "resume" | "fill", boolean>;
}
export interface JobDraft { title: string; departmentName: string; description: string; requirements: string; responsibilities: string; salary?: { min: number; max: number; currency: string; period: string } }

export const STATUS: Record<RequestStatus, { label: string; tone: "plain" | "positive" | "warning" | "danger" }> = {
  draft: { label: "Draft", tone: "plain" },
  in_review: { label: "Waiting for approval", tone: "warning" },
  changes_requested: { label: "Changes requested", tone: "warning" },
  approved: { label: "Approved", tone: "positive" },
  rejected: { label: "Rejected", tone: "danger" },
  on_hold: { label: "On hold", tone: "plain" },
  job_open: { label: "Recruiting", tone: "positive" },
  filled: { label: "Filled", tone: "positive" },
  cancelled: { label: "Cancelled", tone: "plain" },
};

export class HiringError extends Error {
  code?: string;
  /** What is wrong with each answer, by question id. */
  fields?: Record<string, string>;
}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const upload = body instanceof FormData;
  const response = await apiRequest(`/api/hiring${path}`, { method, ...(body === undefined ? {} : { body: upload ? body : JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new HiringError(result.msg || (response.status === 402 ? result.message : "") || "Something went wrong. Please try again.");
    error.code = result.code;
    error.fields = result.fields;
    throw error;
  }
  return result.data;
}

export const getHiringAccess = () => call<HiringAccess>("/access");
export const getHiringForm = () => call<{ version: number; sections: FormSection[]; approvalSteps: Named[] }>("/form");
export const getHiringOptions = () => call<HiringOptions>("/options");
export const getFormSettings = () => call<FormSettings>("/form/settings");
export const getFormVersion = (version: number) => call<FormVersion>(`/form/versions/${version}`);
export const saveFormDraft = (definition: FormDefinition, revision?: number) => call<FormVersion>("/form/draft", "PUT", { sections: definition.sections, approvalSteps: definition.approvalSteps, revision });
export const restoreDefaultForm = (revision?: number) => call<FormVersion>("/form/draft/default", "POST", { revision });
export const discardFormDraft = () => call<null>("/form/draft", "DELETE");
export const publishForm = (revision: number, note: string) => call<FormVersion>("/form/publish", "POST", { revision, note });

export const listHiringRequests = (query: { scope: string; status?: string; search?: string; page?: number }) =>
  call<HiringList>(`/requests?${new URLSearchParams(Object.entries(query).filter(([, value]) => value).map(([key, value]) => [key, String(value)]))}`);
export const getHiringRequest = (id: string) => call<HiringRequest>(`/requests/${id}`);
export const saveHiringRequest = (id: string | null, answers: Answers, formVersion: number) => call<HiringRequest>(id ? `/requests/${id}` : "/requests", id ? "PUT" : "POST", { answers, formVersion });
export const submitHiringRequest = (id: string, formVersion: number) => call<HiringRequest>(`/requests/${id}/submit`, "POST", { formVersion });
export const deleteHiringRequest = (id: string) => call<null>(`/requests/${id}`, "DELETE");
export const decideHiringRequest = (id: string, decision: "approve" | "reject" | "return", notes: string) => call<HiringRequest>(`/requests/${id}/decision`, "POST", { decision, notes });
export const moveHiringRequest = (id: string, move: "cancel" | "hold" | "resume" | "fill", notes: string) => call<HiringRequest>(`/requests/${id}/${move}`, "POST", { notes });
export const saveHrAnswers = (id: string, answers: Answers) => call<HiringRequest>(`/requests/${id}/hr`, "PUT", { answers });
export const getJobDraft = (id: string) => call<JobDraft>(`/requests/${id}/job`);
export const openJobFromRequest = (id: string, details: Record<string, unknown>) => call<HiringRequest>(`/requests/${id}/job`, "POST", details);
export const removeRequestFile = (id: string, fieldId: string, index: number) => call<HiringRequest>(`/requests/${id}/files/${fieldId}/${index}`, "DELETE");
export function addRequestFile(id: string, fieldId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return call<HiringRequest>(`/requests/${id}/files/${fieldId}`, "POST", body);
}
export async function openRequestFile(id: string, fieldId: string, index: number) {
  const response = await apiRequest(`/api/hiring/requests/${id}/files/${fieldId}/${index}`);
  if (!response.ok) throw new Error("The file could not be opened.");
  return response.blob();
}
