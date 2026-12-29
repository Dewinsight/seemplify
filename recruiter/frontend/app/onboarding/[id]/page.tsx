"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Clock, Download, Eye, FileSignature, ListChecks, Plus, RefreshCw, ShieldCheck, XCircle } from "@/components/SeemplifyIcons";
import { Button } from "@/components/ui/button";
import { PdfDocumentPreview } from "@/components/onboarding/pdf-document-preview";
import { OnboardingStatusBadge } from "@/components/onboarding/status-badge";
import {
  getEnvelopeDocumentDownloadBlob,
  getEnvelopeDocumentPreviewBlob,
  getOnboarding,
  revealFormSubmission,
  retryOnboardingHandoff,
  reviewFormSubmission,
  type CandidateOnboarding,
  type OnboardingAuditEvent,
  type OnboardingEnvelopeDocument,
  type OnboardingFormSubmission,
} from "@/services/onboardingService";
import { ActivateEmployee } from "@/components/people-transitions/activate-employee";
import { Field, LoadingLine, Notice } from "@/components/people-transitions/parts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { openFormFile, resendInvitation } from "@/services/employeeTransitionService";
import { toast } from "sonner";

type SignedReviewDocument = {
  key: string;
  envelopeId: string;
  envelopeTitle: string;
  document: OnboardingEnvelopeDocument;
};

function candidateName(onboarding?: CandidateOnboarding | null) {
  if (onboarding?.subject?.name) return onboarding.subject.name;
  const candidate = onboarding?.candidate || {};
  return `${candidate.firstName || ""} ${candidate.lastName || ""}`.trim() || candidate.email || "New hire";
}

function processLabel(onboarding?: CandidateOnboarding | null) {
  const processType = onboarding?.processType || "onboarding";
  if (processType === "exit") return "Exit";
  if (processType === "retirement") return "Retirement";
  return "Onboarding";
}

export default function OnboardingWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [loadError, setLoadError] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteUrl, setInviteUrl] = useState("");
  const [returningFormId, setReturningFormId] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [onboarding, setOnboarding] = useState<CandidateOnboarding | null>(null);
  const [events, setEvents] = useState<OnboardingAuditEvent[]>([]);
  const [selectedReviewKey, setSelectedReviewKey] = useState("");
  const [reviewBlob, setReviewBlob] = useState<Blob | null>(null);
  const [revealedForms, setRevealedForms] = useState<Record<string, OnboardingFormSubmission>>({});
  const [reviewingFormId, setReviewingFormId] = useState("");
  const [retryingHandoff, setRetryingHandoff] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [downloadingReviewKey, setDownloadingReviewKey] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [reviewReloadKey, setReviewReloadKey] = useState(0);

  async function load() {
    try {
      const onboardingResult = await getOnboarding(params.id);
      // Exits, retirements, promotions and transfers have their own page.
      if (onboardingResult.data.decision?.status) return router.replace(`/people-transitions/changes/${params.id}`);
      setOnboarding(onboardingResult.data);
      setEvents(onboardingResult.events || []);
    } catch (error: any) {
      setLoadError(error.message || "This process could not be loaded.");
    }
  }

  async function invite() {
    try {
      setInviting(true);
      const result = await resendInvitation(params.id);
      setInviteUrl(result.url);
      if (result.emailed) toast.success("Invitation sent. The earlier link no longer works");
      else toast.warning("The email was not sent. Copy the link and share it yourself");
      await load();
    } catch (error: any) {
      toast.error(error.message);
    } finally {
      setInviting(false);
    }
  }

  async function openFile(formId: string, fieldKey: string, index: number) {
    // Opened straight away so the browser does not treat it as a pop-up.
    const tab = window.open("", "_blank");
    try {
      const url = URL.createObjectURL(await openFormFile(formId, fieldKey, index));
      if (tab) tab.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error: any) {
      tab?.close();
      toast.error(error.message);
    }
  }

  async function revealSubmission(formId: string) {
    try {
      const revealed = await revealFormSubmission(formId);
      setRevealedForms((current) => ({ ...current, [formId]: revealed }));
      toast.success("Sensitive values revealed for this session");
    } catch (error: any) {
      toast.error(error.message || "Failed to reveal form values");
    }
  }

  async function reviewSubmission(formId: string, decision: "approved" | "rejected", reason = "") {
    try {
      setReviewingFormId(formId);
      await reviewFormSubmission(formId, decision, reason);
      toast.success(decision === "approved" ? "Form approved" : "Form sent back to the new hire");
      setReturningFormId("");
      setReturnReason("");
      setRevealedForms((current) => {
        const next = { ...current };
        delete next[formId];
        return next;
      });
      await load();
    } catch (error: any) {
      toast.error(error.message || "Failed to review form");
    } finally {
      setReviewingFormId("");
    }
  }

  async function retryHandoff() {
    try {
      setRetryingHandoff(true);
      await retryOnboardingHandoff(params.id);
      toast.success("Handoff retry completed");
      await load();
    } catch (error: any) {
      toast.error(error.message || "Failed to retry handoff");
    } finally {
      setRetryingHandoff(false);
    }
  }

  async function downloadReviewDocument(item: SignedReviewDocument) {
    try {
      setDownloadingReviewKey(item.key);
      const { blob, filename } = await getEnvelopeDocumentDownloadBlob(item.envelopeId, item.document._id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename || `${item.document.title || "signed-document"}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      toast.error(error.message || "Failed to download document");
    } finally {
      setDownloadingReviewKey("");
    }
  }

  useEffect(() => {
    load();
  }, [params.id]);

  const signedReviewDocuments = useMemo<SignedReviewDocument[]>(() => {
    return (onboarding?.envelopes || []).flatMap((envelope) =>
      (envelope.documents || [])
        .filter((document) =>
          Boolean(document.signedPdf?.url || document.signedPdf?.downloadUrl) ||
          ["signed", "completed"].includes(document.status)
        )
        .map((document) => ({
          key: `${envelope._id}:${document._id}`,
          envelopeId: envelope._id,
          envelopeTitle: envelope.title,
          document,
        }))
    );
  }, [onboarding?.envelopes]);
  const selectedReviewDocument = signedReviewDocuments.find((item) => item.key === selectedReviewKey) || signedReviewDocuments[0];
  const transitionSummary = useMemo(() => {
    const workflowItems = onboarding?.workflowItems || [];
    const documents = (onboarding?.envelopes || []).flatMap((envelope) => envelope.documents || []);
    const completedWorkflow = workflowItems.filter((item) => ["completed", "skipped"].includes(item.status)).length;
    const overdueWorkflow = workflowItems.filter((item) => item.isOverdue).length;
    const completedDocuments = documents.filter((document) => ["signed", "completed"].includes(document.status)).length;
    return {
      workflow: `${completedWorkflow}/${workflowItems.length}`,
      forms: onboarding?.forms?.length || 0,
      documents: `${completedDocuments}/${documents.length}`,
      overdue: overdueWorkflow,
    };
  }, [onboarding]);

  useEffect(() => {
    if (signedReviewDocuments.length === 0) {
      setSelectedReviewKey("");
      return;
    }

    if (!signedReviewDocuments.some((item) => item.key === selectedReviewKey)) {
      setSelectedReviewKey(signedReviewDocuments[0].key);
    }
  }, [signedReviewDocuments, selectedReviewKey]);

  useEffect(() => {
    if (!selectedReviewDocument) {
      setReviewBlob(null);
      return;
    }

    let cancelled = false;

    async function loadReviewDocument() {
      try {
        setReviewLoading(true);
        setReviewError("");
        const blob = await getEnvelopeDocumentPreviewBlob(selectedReviewDocument!.envelopeId, selectedReviewDocument!.document._id);
        if (!cancelled) setReviewBlob(blob);
      } catch (error: any) {
        if (!cancelled) {
          setReviewBlob(null);
          setReviewError(error.message || "Failed to load signed document");
        }
      } finally {
        if (!cancelled) setReviewLoading(false);
      }
    }

    loadReviewDocument();
    return () => {
      cancelled = true;
    };
  }, [selectedReviewDocument?.envelopeId, selectedReviewDocument?.document._id, reviewReloadKey]);

  if (!onboarding) {
    return <div className="mx-auto max-w-5xl p-8">{loadError ? <Notice tone="danger">{loadError}</Notice> : <LoadingLine>Loading this process</LoadingLine>}</div>;
  }
  const isOnboarding = (onboarding.processType || "onboarding") === "onboarding";
  const name = candidateName(onboarding);
  const stillOnboarding = isOnboarding && ["pending", "in_progress", "draft"].includes(onboarding.status);
  const canActivate = isOnboarding && (onboarding.status === "ready_to_provision" || (onboarding.status === "failed" && onboarding.identityAction?.status === "failed"));

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-screen-2xl px-4 py-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <OnboardingStatusBadge status={onboarding.status} />
              <span className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600">{processLabel(onboarding)}</span>
              <span className="text-xs text-slate-500">{onboarding.candidate?.email}</span>
            </div>
            <h1 className="text-2xl font-semibold text-suite-ink">{name}</h1>
            <p className="mt-2 text-sm text-slate-600">{onboarding.title}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {stillOnboarding && <Button variant="outline" busy={inviting} onClick={invite}>Send invitation again</Button>}
            {canActivate && <ActivateEmployee onboardingId={onboarding._id} name={name} employment={onboarding.employment} jobTitle={onboarding.candidate?.position} onDone={load} />}
          </div>
        </div>
        <div className="mb-5 space-y-3 empty:hidden">
          {canActivate && <Notice tone={onboarding.status === "failed" ? "warning" : "positive"}>{onboarding.status === "failed" ? `The employee account was not created. ${onboarding.identityAction?.lastError || ""} You can try again.` : `Everything ${name} had to do is finished and approved. Make them an employee when you are ready.`}</Notice>}
          {["provisioned", "completed"].includes(onboarding.status) && isOnboarding && <Notice tone="positive">{name} is an employee. This record stays here as their onboarding history.</Notice>}
          {inviteUrl && (
            <Notice>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-all">Private link for {name}: {inviteUrl}</span>
                <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(inviteUrl).then(() => toast.success("Link copied"), () => toast.error("The link could not be copied. Select it and copy it yourself"))}>Copy link</Button>
              </div>
            </Notice>
          )}
          {stillOnboarding && onboarding.inviteTokenExpiresAt && !inviteUrl && (
            <Notice tone={new Date(onboarding.inviteTokenExpiresAt) < new Date() ? "warning" : "plain"}>{new Date(onboarding.inviteTokenExpiresAt) < new Date() ? "The invitation link has expired. If they have not signed up yet, send it again." : `The invitation link works until ${new Date(onboarding.inviteTokenExpiresAt).toLocaleDateString()}.`}</Notice>
          )}
        </div>

        <div className="mb-5 grid gap-3 md:grid-cols-4">
          <div className="rounded-md border bg-white p-4">
            <div className="flex items-center justify-between gap-3 text-sm text-slate-500">
              <span>Workflow</span>
              <ListChecks className="h-4 w-4" />
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-950">{transitionSummary.workflow}</div>
          </div>
          <div className="rounded-md border bg-white p-4">
            <div className="flex items-center justify-between gap-3 text-sm text-slate-500">
              <span>Forms</span>
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-950">{transitionSummary.forms}</div>
          </div>
          <div className="rounded-md border bg-white p-4">
            <div className="flex items-center justify-between gap-3 text-sm text-slate-500">
              <span>Documents</span>
              <FileSignature className="h-4 w-4" />
            </div>
            <div className="mt-2 text-2xl font-semibold text-slate-950">{transitionSummary.documents}</div>
          </div>
          <div className="rounded-md border bg-white p-4">
            <div className="flex items-center justify-between gap-3 text-sm text-slate-500">
              <span>Overdue</span>
              <Clock className="h-4 w-4" />
            </div>
            <div className={`mt-2 text-2xl font-semibold ${transitionSummary.overdue ? "text-rose-700" : "text-slate-950"}`}>{transitionSummary.overdue}</div>
          </div>
        </div>

        <main className="space-y-5">
            <section className="rounded-md border bg-white">
              <div className="border-b p-4">
                <h2 className="text-lg font-semibold text-slate-950">Steps</h2>
                <p className="text-sm text-slate-500">What has to happen before this is finished, and who does it.</p>
              </div>
              <div className="divide-y">
                {(onboarding.workflowItems || []).length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">No workflow items have been created.</div>
                ) : (onboarding.workflowItems || []).map((item) => (
                  <div key={item._id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="font-medium text-slate-950">{item.title}</div>
                      <div className="mt-1 text-sm text-slate-500">
                        {item.ownerType === "candidate" ? `For ${name}` : item.ownerType === "system" ? "Done by Seemplify" : `For ${item.ownerName || "HR"}`}
                        {item.dueAt ? `, due ${new Date(item.dueAt).toLocaleDateString()}` : ""}
                      </div>
                    </div>
                    <OnboardingStatusBadge status={item.status} />
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-md border bg-white">
              <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-slate-950">Their details</h2>
                  <p className="text-sm text-slate-500">Bank and tax values are hidden. Showing them is recorded in the activity below.</p>
                </div>
                {(onboarding.handoffs || []).some((handoff) => handoff.status === "failed") && (
                  <Button type="button" variant="outline" onClick={retryHandoff} disabled={retryingHandoff}>
                    <ArrowRight className="h-4 w-4" />
                    {retryingHandoff ? "Retrying..." : "Retry handoff"}
                  </Button>
                )}
              </div>
              <div className="divide-y">
                {(onboarding.forms || []).length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">No form has been set for this process.</div>
                ) : (onboarding.forms || []).map((form) => {
                  const visibleForm = revealedForms[form._id] || form;
                  return (
                    <div key={form._id} className="p-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="flex items-center gap-2">
                            <ShieldCheck className="h-4 w-4 text-emerald-700" />
                            <h3 className="font-semibold text-slate-950">{form.title}</h3>
                          </div>
                          <div className="mt-1 text-sm text-slate-500">
                            {form.values?.length || 0} answers{form.hasSensitiveValues ? ", some hidden" : ""}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <OnboardingStatusBadge status={form.status} />
                          {form.hasSensitiveValues && (
                            <Button type="button" size="sm" variant="outline" onClick={() => revealSubmission(form._id)}>
                              <Eye className="h-4 w-4" />
                              Show hidden values
                            </Button>
                          )}
                          {form.status === "under_review" && (
                            <>
                              <Button type="button" size="sm" onClick={() => reviewSubmission(form._id, "approved")} disabled={reviewingFormId === form._id}>
                                <CheckCircle2 className="h-4 w-4" />
                                Approve
                              </Button>
                              <Button type="button" size="sm" variant="outline" onClick={() => setReturningFormId(form._id)} disabled={reviewingFormId === form._id}>
                                <XCircle className="h-4 w-4" />
                                Send back
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                      {form.rejectionReason && form.status === "rejected" && <p className="mt-3 text-sm text-suite-danger">Sent back: {form.rejectionReason}</p>}
                      <div className="mt-4 overflow-x-auto rounded-md border">
                        <table className="w-full min-w-[720px] text-sm">
                          <thead className="bg-slate-50 text-left text-[0.8125rem] text-slate-500">
                            <tr>
                              <th className="px-3 py-2 font-medium">Question</th>
                              <th className="px-3 py-2 font-medium">Answer</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {(visibleForm.values || []).map((value) => (
                              <tr key={value.key}>
                                <td className="px-3 py-2 font-medium text-slate-900">{value.label}</td>
                                <td className="px-3 py-2 text-slate-600">
                                  {value.files?.length ? (
                                    <span className="flex flex-wrap gap-2">
                                      {value.files.map((file, index) => (
                                        <Button key={index} type="button" size="sm" variant="outline" onClick={() => openFile(form._id, value.key, index)}><Eye className="h-4 w-4" />{file.originalName || "Open file"}</Button>
                                      ))}
                                    </span>
                                  ) : value.revealedValue !== undefined ? String(value.revealedValue) : value.valuePreview || String(value.value ?? "") || "Not given"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-md border bg-white">
              <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-slate-950">Signed documents</h2>
                  <p className="text-sm text-slate-500">Documents everyone has signed.</p>
                </div>
                {selectedReviewDocument && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => downloadReviewDocument(selectedReviewDocument)}
                      disabled={downloadingReviewKey === selectedReviewDocument.key}
                    >
                      <Download className="h-4 w-4" />
                      {downloadingReviewKey === selectedReviewDocument.key ? "Downloading..." : "Download"}
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setReviewReloadKey((key) => key + 1)} disabled={reviewLoading}>
                      <RefreshCw className={`h-4 w-4 ${reviewLoading ? "animate-spin" : ""}`} />
                      Refresh
                    </Button>
                  </div>
                )}
              </div>

              {signedReviewDocuments.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No signed documents are ready for review yet.</div>
              ) : (
                <div className="grid lg:grid-cols-[340px_minmax(0,1fr)]">
                  <div className="max-h-[760px] overflow-y-auto border-b lg:border-b-0 lg:border-r">
                    {signedReviewDocuments.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setSelectedReviewKey(item.key)}
                        className={`flex w-full items-start justify-between gap-3 border-b p-4 text-left hover:bg-slate-50 ${selectedReviewDocument?.key === item.key ? "bg-slate-50" : ""}`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-950">{item.document.title}</div>
                          <div className="mt-1 truncate text-xs text-slate-500">{item.envelopeTitle}</div>
                          <div className="mt-2 text-xs text-slate-500">{item.document.signedAt ? new Date(item.document.signedAt).toLocaleString() : "Signed PDF available"}</div>
                        </div>
                        <OnboardingStatusBadge status={item.document.status} />
                      </button>
                    ))}
                  </div>
                  <div className="h-[760px]">
                    {reviewLoading ? (
                      <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading signed document...</div>
                    ) : reviewBlob && selectedReviewDocument ? (
                      <PdfDocumentPreview
                        blob={reviewBlob}
                        title={selectedReviewDocument.document.title}
                        emptyMessage="No signed document preview is available."
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-slate-500">
                        {reviewError || "Select a signed document to review."}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>

            <section className="rounded-md border bg-white">
              <div className="flex items-center justify-between border-b p-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-950">Envelopes</h2>
                  <p className="text-sm text-slate-500">Groups of documents sent for signing.</p>
                </div>
                <Button asChild variant="outline">
                  <Link href="/people-transitions/documents/new"><Plus className="h-4 w-4" /> New document</Link>
                </Button>
              </div>
              <div className="divide-y">
                {(onboarding.envelopes || []).length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">No envelopes yet.</div>
                ) : (onboarding.envelopes || []).map((envelope) => (
                  <Link key={envelope._id} href={`/people-transitions/envelopes/${envelope._id}`} className="flex items-center justify-between gap-3 p-4 hover:bg-slate-50">
                    <div>
                      <div className="font-medium text-slate-950">{envelope.title}</div>
                      <div className="text-xs text-slate-500">{envelope.documents?.length || 0} documents - {new Date(envelope.createdAt).toLocaleString()}</div>
                    </div>
                    <OnboardingStatusBadge status={envelope.status} />
                  </Link>
                ))}
              </div>
            </section>

            <section className="rounded-md border bg-white">
              <div className="border-b p-4">
                <h2 className="text-lg font-semibold text-slate-950">Activity</h2>
              </div>
              <div className="divide-y">
                {events.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">No activity yet.</div>
                ) : events.map((event) => (
                  <div key={event._id} className="p-4">
                    <div className="text-sm font-medium text-slate-950">{event.action.replace(/_/g, " ")}</div>
                    <div className="text-xs text-slate-500">{event.actorName || event.actorEmail || event.actorType} - {new Date(event.createdAt).toLocaleString()}</div>
                  </div>
                ))}
              </div>
            </section>
        </main>
      </div>
      <Dialog open={Boolean(returningFormId)} onOpenChange={(open) => !open && !reviewingFormId && setReturningFormId("")}>
        <DialogContent className="people-transitions-theme">
          <DialogHeader><DialogTitle>Send the form back to {name}?</DialogTitle><DialogDescription>They can correct it and submit it again. Their other answers are kept.</DialogDescription></DialogHeader>
          <Field label="What should they change?" required>{(id) => <Textarea id={id} rows={3} maxLength={2000} value={returnReason} onChange={(event) => setReturnReason(event.target.value)} />}</Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReturningFormId("")}>Keep it</Button>
            <Button busy={Boolean(reviewingFormId)} disabled={!returnReason.trim()} onClick={() => reviewSubmission(returningFormId, "rejected", returnReason)}>Send back</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
