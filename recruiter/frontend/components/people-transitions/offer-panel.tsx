"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDay, recordOffer, type OfferStatus } from "@/services/employeeTransitionService";
import { Field, Notice, Section } from "./parts";
import { useTransitionAccess } from "./use-transition-access";

type Offer = { status?: OfferStatus; startDate?: string; decidedAt?: string; sentAt?: string };
type Answer = Exclude<OfferStatus, "none">;

/** Where recruitment hands over to HR: an accepted offer makes a candidate a new hire. */
export function OfferPanel({ candidateId, name, status, offer, onboardingStarted, onChange }: {
  candidateId: string; name: string; status?: string; onboardingStarted: boolean;
  offer?: Offer;
  onChange: (offer: Offer, status: string) => void;
}) {
  const { access } = useTransitionAccess();
  const [question, setQuestion] = useState<Answer | null>(null);
  const [startDate, setStartDate] = useState(offer?.startDate?.slice(0, 10) || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Candidates hired before offers were recorded count as accepted.
  const current: OfferStatus = offer?.status && offer.status !== "none" ? offer.status : status === "Hired" ? "accepted" : status === "Offered" ? "sent" : "none";

  const words: Record<OfferStatus, string> = {
    none: `Record an offer when you make one to ${name}. Nothing is sent from here.`,
    sent: "The offer is with the candidate. Record their answer when you have it.",
    accepted: onboardingStarted ? "The offer was accepted and onboarding has started." : "The offer was accepted. They are a new hire, waiting for onboarding.",
    declined: "The candidate turned the offer down.",
  };
  const questions: Record<Answer, { title: string; text: string; action: string }> = {
    sent: { title: `Record an offer to ${name}?`, text: "Their status becomes Offered. Send the offer letter yourself.", action: "Record offer" },
    accepted: {
      title: `Did ${name} accept the offer?`,
      text: access?.canManage ? "They become a new hire and get an email with a private link to complete their onboarding details." : "They become a new hire. HR sees them in the list of people to onboard.",
      action: "Record acceptance",
    },
    declined: { title: `Did ${name} turn the offer down?`, text: "Their status becomes Rejected and no onboarding starts.", action: "Record as declined" },
  };

  async function save() {
    if (!question) return;
    setSaving(true);
    setError("");
    try {
      const result = await recordOffer(candidateId, { status: question, startDate: startDate || undefined });
      onChange(result.offer || { status: question }, result.status);
      setQuestion(null);
      toast.success(question !== "accepted" ? "Offer updated"
        : result.waitingForHr ? "Accepted. HR can now start onboarding"
        : result.emailed === false ? "Accepted. The invitation email was not sent, so open the onboarding and copy the link"
        : "Accepted, and the onboarding invitation was sent");
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Offer" description={words[current]} action={
      <div className="flex flex-wrap gap-2">
        {(current === "none" || current === "declined") && <Button onClick={() => setQuestion("sent")}>Record offer</Button>}
        {current === "sent" && <><Button variant="outline" onClick={() => setQuestion("declined")}>Offer declined</Button><Button onClick={() => setQuestion("accepted")}>Offer accepted</Button></>}
        {current === "accepted" && !onboardingStarted && access?.canManage && <Button asChild><Link href={`/people-transitions/new?candidateId=${candidateId}`}>Start onboarding</Link></Button>}
      </div>
    }>
      <p className="text-sm text-suite-muted">{offer?.startDate ? `Agreed start date: ${formatDay(offer.startDate)}` : "No start date agreed yet."}</p>
      <Dialog open={Boolean(question)} onOpenChange={(open) => !open && !saving && setQuestion(null)}>
        {question && (
          <DialogContent className="people-transitions-theme">
            <DialogHeader><DialogTitle>{questions[question].title}</DialogTitle><DialogDescription>{questions[question].text}</DialogDescription></DialogHeader>
            {question !== "declined" && <Field label="Start date">{(id) => <Input id={id} type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />}</Field>}
            {error && <Notice tone="danger">{error}</Notice>}
            <DialogFooter><Button variant="outline" disabled={saving} onClick={() => setQuestion(null)}>Not yet</Button><Button busy={saving} onClick={save}>{questions[question].action}</Button></DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </Section>
  );
}
