"use client";

import { PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  ImageIcon,
  ListChecks,
  ListPlus,
  Mail,
  MousePointer2,
  Plus,
  Search,
  Send,
  Signature,
  Trash2,
  Type,
  Upload,
  UserPlus,
  UserRound,
  ZoomIn,
  ZoomOut,
} from "@/components/SeemplifyIcons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { OnboardingStatusBadge } from "@/components/onboarding/status-badge";
import { PdfPagePreview } from "@/components/onboarding/pdf-page-preview";
import { formatDay, getNewHires, type NewHire } from "@/services/employeeTransitionService";
import { getCandidateList } from "@/services/candidateListService";
import organizationService from "@/services/organizationService";
import {
  createEnvelope,
  getCandidateFormDefaults,
  getDocumentPreviewBlob,
  getDocuments,
  getPacketTemplates,
  newSignatureField,
  sendEnvelope,
  startOnboarding,
  uploadDocument,
  type OnboardingDocument,
  type OnboardingFormField,
  type OnboardingPacketTemplate,
  type ProcessType,
  type SignatureField,
} from "@/services/onboardingService";
import { toast } from "sonner";
import { BusyMark } from "@/components/BusyMark";

type WizardStep = "candidate" | "details" | "documents" | "signers" | "fields" | "send";
type WizardSigner = {
  key: string;
  role: "candidate" | "internal";
  name: string;
  email: string;
  order: number;
  locked?: boolean;
  source?: "candidate" | "member" | "manual";
  memberId?: string;
  roleLabel?: string;
};
type OrganizationMember = {
  _id: string;
  role?: string;
  status?: string;
  user?: {
    _id?: string;
    email?: string;
    profile?: {
      firstName?: string;
      lastName?: string;
      displayName?: string;
    };
  };
};
type FieldResizeHandle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";
type FieldCanvasMode = "edit" | "preview";
type FieldInteraction =
  | { mode: "move"; id: string; dx: number; dy: number }
  | { mode: "resize"; id: string; handle: FieldResizeHandle; startX: number; startY: number; startField: SignatureField };

const steps: Array<{ key: WizardStep; label: string }> = [
  { key: "candidate", label: "New hire" },
  { key: "details", label: "Details" },
  { key: "documents", label: "Documents" },
  { key: "signers", label: "Signers" },
  { key: "fields", label: "Fields" },
  { key: "send", label: "Review" },
];

const fieldIcons = {
  signature: Signature,
  date: CalendarDays,
  name: UserRound,
  email: Mail,
  text: Type,
  image: ImageIcon,
};

const candidateFormFieldTypeOptions: Array<{ value: OnboardingFormField["type"]; label: string }> = [
  { value: "text", label: "Text" },
  { value: "textarea", label: "Long text" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "date", label: "Date" },
  { value: "number", label: "Number" },
  { value: "select", label: "Select" },
  { value: "checkbox", label: "Checkbox" },
  { value: "bank_account", label: "Bank account" },
  { value: "routing_number", label: "Routing number" },
  { value: "tax_id", label: "Tax or NI ID" },
  { value: "address", label: "Address" },
  { value: "file", label: "File upload" },
  { value: "image", label: "Image upload" },
];

const resizeHandles: FieldResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const resizeHandleClassNames: Record<FieldResizeHandle, string> = {
  n: "left-1/2 top-[-6px] -translate-x-1/2 cursor-ns-resize",
  s: "bottom-[-6px] left-1/2 -translate-x-1/2 cursor-ns-resize",
  e: "right-[-6px] top-1/2 -translate-y-1/2 cursor-ew-resize",
  w: "left-[-6px] top-1/2 -translate-y-1/2 cursor-ew-resize",
  nw: "left-[-6px] top-[-6px] cursor-nwse-resize",
  ne: "right-[-6px] top-[-6px] cursor-nesw-resize",
  sw: "bottom-[-6px] left-[-6px] cursor-nesw-resize",
  se: "bottom-[-6px] right-[-6px] cursor-nwse-resize",
};

const MIN_FIELD_WIDTH = 0.015;
const MIN_FIELD_HEIGHT = 0.012;

function candidateName(candidate: NewHire) {
  return `${candidate.firstName || ""} ${candidate.lastName || ""}`.trim() || candidate.email || "New hire";
}



function signerKey(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function memberName(member: OrganizationMember) {
  const profile = member.user?.profile || {};
  return profile.displayName ||
    `${profile.firstName || ""} ${profile.lastName || ""}`.trim() ||
    member.user?.email ||
    "Team member";
}

function memberEmail(member: OrganizationMember) {
  return member.user?.email || "";
}

function memberRoleLabel(role?: string) {
  return (role || "member").replace(/_/g, " ");
}

function roundUnit(value: number) {
  return Number(value.toFixed(4));
}

function clampUnit(value: number, min = 0, max = 1) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function displayScaleFromPercent(value: number | string, fallback: number) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return clampUnit(number / 100, 0.35, 2.5);
}

function clampFieldRect(rect: Pick<SignatureField, "x" | "y" | "width" | "height">) {
  const width = clampUnit(rect.width, MIN_FIELD_WIDTH, 1);
  const height = clampUnit(rect.height, MIN_FIELD_HEIGHT, 1);
  return {
    width: roundUnit(width),
    height: roundUnit(height),
    x: roundUnit(clampUnit(rect.x, 0, 1 - width)),
    y: roundUnit(clampUnit(rect.y, 0, 1 - height)),
  };
}

function fieldLabel(signer: WizardSigner, type: SignatureField["type"]) {
  const noun = type === "signature" ? "signature" : type === "date" ? "date signed" : type === "text" ? "fillable text" : type === "image" ? "image upload" : type;
  return `${signer.name || signer.email || "Signer"} ${noun}`;
}

function fieldTypeLabel(type: SignatureField["type"]) {
  if (type === "text") return "New hire text";
  if (type === "image") return "New hire image";
  if (type === "date") return "Date";
  if (type === "name") return "Name";
  if (type === "email") return "Email";
  return "Signature";
}

function fieldPreviewValue(field: SignatureField, signer?: WizardSigner) {
  if (field.type === "text") return field.placeholder || field.label || "New hire text";
  if (field.type === "image") return field.placeholder || field.label || "New hire image";
  if (field.type === "date") return "Date signed";
  if (field.type === "name") return signer?.name || "Signer name";
  if (field.type === "email") return signer?.email || "Signer email";
  return field.label || "Signature";
}

function formFieldTypeLabel(type: OnboardingFormField["type"]) {
  return candidateFormFieldTypeOptions.find((option) => option.value === type)?.label || type;
}

function formFieldKey(label: string, fallback: string) {
  const words = String(label || fallback)
    .trim()
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  const key = words
    .map((word, index) => index === 0 ? word.toLowerCase() : `${word[0]?.toUpperCase() || ""}${word.slice(1).toLowerCase()}`)
    .join("");
  return key || fallback;
}

function newCandidateFormField(type: OnboardingFormField["type"] = "text", order = 10): OnboardingFormField {
  const timestamp = Date.now();
  const label = type === "image" ? "Image upload" : type === "file" ? "Supporting file" : "New field";
  const key = formFieldKey(label, `field${timestamp}`);
  return {
    id: `${key}-${timestamp}`,
    key,
    label,
    type,
    required: false,
    sensitive: type === "bank_account" || type === "routing_number" || type === "tax_id",
    placeholder: "",
    helpText: type === "image" ? "Upload a clear image requested by HR." : "",
    order,
  };
}

function orderCandidateFormFields(fields: OnboardingFormField[]) {
  return fields.map((field, index) => ({ ...field, order: (index + 1) * 10 }));
}

function normalizeDocumentFields(document: OnboardingDocument, signers: WizardSigner[]) {
  const signerKeys = new Set(signers.map((signer) => signer.key));
  const candidateSigner = signers.find((signer) => signer.role === "candidate");
  const firstInternalSigner = signers.find((signer) => signer.role === "internal");
  const sourceFields = document.signatureFields?.length ? document.signatureFields : [newSignatureField("candidate")];

  return sourceFields.map((field) => {
    const fallbackSigner = field.role === "internal" ? firstInternalSigner || candidateSigner : candidateSigner;
    const signer = field.signerKey && signerKeys.has(field.signerKey)
      ? signers.find((item) => item.key === field.signerKey)
      : fallbackSigner;

    return {
      ...field,
      signerKey: signer?.key || "candidate-primary",
      role: signer?.role || field.role || "candidate",
      label: field.label || (signer ? fieldLabel(signer, field.type) : field.type),
      ...clampFieldRect(field),
    };
  });
}

const processType: ProcessType = "onboarding";

export default function NewHireOnboardingWizard({ onBack }: { onBack: () => void }) {
  const searchParams = useSearchParams();
  const initialCandidateId = searchParams.get("candidateId") || "";
  const initialCandidateListId = searchParams.get("candidateListId") || "";
  const initialCandidateIdsParam = searchParams.get("candidateIds") || "";
  const initialCandidateIds = useMemo(() => {
    const candidateIds = initialCandidateIdsParam
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (initialCandidateId) candidateIds.unshift(initialCandidateId);
    return Array.from(new Set(candidateIds));
  }, [initialCandidateId, initialCandidateIdsParam]);
  const initialCandidateKey = initialCandidateIds.join(",");
  const pageRef = useRef<HTMLDivElement | null>(null);
  const documentUploadInputRef = useRef<HTMLInputElement | null>(null);
  const [step, setStep] = useState<WizardStep>("candidate");
  const [candidates, setCandidates] = useState<NewHire[]>([]);
  const [documents, setDocuments] = useState<OnboardingDocument[]>([]);
  const [packetTemplates, setPacketTemplates] = useState<OnboardingPacketTemplate[]>([]);
  const [organizationMembers, setOrganizationMembers] = useState<OrganizationMember[]>([]);
  const [candidateSearch, setCandidateSearch] = useState("");
  const [selectedCandidate, setSelectedCandidate] = useState<NewHire | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [pickedPeople, setPickedPeople] = useState<NewHire[]>([]);
  const [leftOut, setLeftOut] = useState(0);
  const [newHiresLoading, setNewHiresLoading] = useState(true);
  const [candidateFormTitle, setCandidateFormTitle] = useState("");
  const [candidateFormDescription, setCandidateFormDescription] = useState("");
  const [candidateFormFields, setCandidateFormFields] = useState<OnboardingFormField[]>([]);
  const [candidateFormDefaults, setCandidateFormDefaults] = useState<{ title: string; description?: string; fields: OnboardingFormField[] } | null>(null);
  const [candidateFormDefaultsLoading, setCandidateFormDefaultsLoading] = useState(false);
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([]);
  const [documentUploadTitle, setDocumentUploadTitle] = useState("");
  const [documentUploadFile, setDocumentUploadFile] = useState<File | null>(null);
  const [documentUploading, setDocumentUploading] = useState(false);
  const [selectedPacketTemplateId, setSelectedPacketTemplateId] = useState("none");
  const [manualSigners, setManualSigners] = useState<WizardSigner[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [documentFieldsById, setDocumentFieldsById] = useState<Record<string, SignatureField[]>>({});
  const [activeDocumentId, setActiveDocumentId] = useState("");
  const [activeFieldId, setActiveFieldId] = useState("");
  const [placementSignerKey, setPlacementSignerKey] = useState("candidate-primary");
  const [placementFieldType, setPlacementFieldType] = useState<SignatureField["type"]>("signature");
  const [fieldPreviewBlob, setFieldPreviewBlob] = useState<Blob | null>(null);
  const [fieldPreviewLoading, setFieldPreviewLoading] = useState(false);
  const [fieldPreviewError, setFieldPreviewError] = useState("");
  const [fieldPreviewPage, setFieldPreviewPage] = useState(1);
  const [fieldPreviewPageCount, setFieldPreviewPageCount] = useState(1);
  const [fieldPreviewPageSize, setFieldPreviewPageSize] = useState<{ width: number; height: number } | null>(null);
  const [fieldCanvasMode, setFieldCanvasMode] = useState<FieldCanvasMode>("edit");
  const [fieldCanvasZoom, setFieldCanvasZoom] = useState(1);
  const [fieldCanvasWidthScale, setFieldCanvasWidthScale] = useState(1);
  const [fieldCanvasHeightScale, setFieldCanvasHeightScale] = useState(1);
  const [interaction, setInteraction] = useState<FieldInteraction | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState("");
  const [sendingNow, setSendingNow] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    Promise.all([getDocuments(), getPacketTemplates(processType)])
      .then(([documentResult, packetTemplateResult]) => {
        setDocuments(documentResult.filter((document) => document.status !== "archived"));
        setPacketTemplates(packetTemplateResult);
      })
      .catch((error: any) => toast.error(error.message || "Your documents could not be loaded"));
  }, []);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      setNewHiresLoading(true);
      getNewHires({ search: candidateSearch })
        .then((result) => current && setCandidates(result))
        .catch((error: any) => current && toast.error(error.message || "New hires could not be loaded"))
        .finally(() => current && setNewHiresLoading(false));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [candidateSearch]);

  useEffect(() => {
    let cancelled = false;
    async function loadCandidateFormDefaults() {
      try {
        setCandidateFormDefaultsLoading(true);
        const defaults = await getCandidateFormDefaults(processType);
        if (cancelled) return;
        const orderedFields = orderCandidateFormFields(defaults.fields || []);
        setCandidateFormDefaults({
          title: defaults.title,
          description: defaults.description,
          fields: orderedFields,
        });
        setCandidateFormTitle(defaults.title || "");
        setCandidateFormDescription(defaults.description || "");
        setCandidateFormFields(orderedFields);
      } catch (error: any) {
        if (!cancelled) {
          setCandidateFormDefaults(null);
          setCandidateFormFields([]);
          toast.error(error.message || "The details form could not be loaded");
        }
      } finally {
        if (!cancelled) setCandidateFormDefaultsLoading(false);
      }
    }

    loadCandidateFormDefaults();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadMembers() {
      try {
        const result = await organizationService.getOrganizationMembers();
        if (!cancelled) setOrganizationMembers(result.members || []);
      } catch (error: any) {
        if (!cancelled) {
          setOrganizationMembers([]);
          toast.error(error.message || "Your colleagues could not be loaded");
        }
      }
    }

    loadMembers();
    return () => {
      cancelled = true;
    };
  }, []);

  // Recruiter can link here with people or a saved list. Only those who
  // accepted an offer can be onboarded, so the rest are left out and named.
  useEffect(() => {
    if (!initialCandidateKey && !initialCandidateListId) return;
    let cancelled = false;
    async function preselect() {
      try {
        const [newHires, list] = await Promise.all([
          getNewHires(),
          initialCandidateListId ? getCandidateList(initialCandidateListId) : null,
        ]);
        if (cancelled) return;
        const wanted = new Set([
          ...initialCandidateKey.split(",").filter(Boolean),
          ...(list?.entries || []).map((entry) => (typeof entry.candidate === "object" ? entry.candidate?._id : entry.candidate)).filter(Boolean) as string[],
        ]);
        const eligible = newHires.filter((person) => wanted.has(person._id));
        setCandidateSelection(eligible.map((person) => person._id), eligible);
        setLeftOut(wanted.size - eligible.length);
      } catch (error: any) {
        if (!cancelled) toast.error(error.message || "The people you chose could not be loaded");
      }
    }
    preselect();
    return () => {
      cancelled = true;
    };
  }, [initialCandidateKey, initialCandidateListId]);

  const selectedCandidates = useMemo(() => {
    const byId = new Map([...pickedPeople, ...candidates].map((candidate) => [candidate._id, candidate]));
    return selectedCandidateIds
      .map((id) => byId.get(id))
      .filter(Boolean) as NewHire[];
  }, [candidates, pickedPeople, selectedCandidateIds]);

  const selectedCandidateCount = selectedCandidateIds.length;

  const candidateSigner = useMemo<WizardSigner | null>(() => {
    if (!selectedCandidateCount) return null;
    if (selectedCandidateCount > 1) {
      return {
        key: "candidate-primary",
        role: "candidate",
        name: `${selectedCandidateCount} new hires`,
        email: "Set for each new hire",
        order: 1,
        locked: true,
        source: "candidate",
      };
    }
    if (!selectedCandidate) return null;
    return {
      key: "candidate-primary",
      role: "candidate",
      name: candidateName(selectedCandidate),
      email: selectedCandidate.email || "",
      order: 1,
      locked: true,
      source: "candidate",
    };
  }, [selectedCandidate, selectedCandidateCount]);

  const signers = useMemo(() => {
    const roster = candidateSigner ? [candidateSigner, ...manualSigners] : manualSigners;
    return roster
      .map((signer, index) => ({ ...signer, order: Math.max(1, Number(signer.order || index + 1)) }))
      .sort((a, b) => a.order - b.order);
  }, [candidateSigner, manualSigners]);

  const selectedDocuments = useMemo(
    () => selectedDocumentIds
      .map((id) => documents.find((document) => document._id === id))
      .filter(Boolean) as OnboardingDocument[],
    [documents, selectedDocumentIds]
  );
  const recruiterMembers = useMemo(() => {
    const allowedRoles = new Set(["owner", "admin", "hr_manager", "recruiter", "hiring_manager", "interviewer"]);
    return organizationMembers
      .filter((member) => member.status !== "inactive")
      .filter((member) => memberEmail(member))
      .filter((member) => !member.role || allowedRoles.has(member.role))
      .sort((a, b) => memberName(a).localeCompare(memberName(b)));
  }, [organizationMembers]);

  const activeDocument = selectedDocuments.find((document) => document._id === activeDocumentId) || selectedDocuments[0];
  const activeDocumentFields = activeDocument ? documentFieldsById[activeDocument._id] || [] : [];
  const visibleFields = activeDocumentFields.filter((field) => field.page === fieldPreviewPage);
  const activeField = activeDocumentFields.find((field) => field.id === activeFieldId);
  const fieldCanvasWidthPercent = Math.round(fieldCanvasZoom * fieldCanvasWidthScale * 100);
  const fieldCanvasAspectRatio = fieldPreviewPageSize
    ? `${fieldPreviewPageSize.width * fieldCanvasWidthScale} / ${fieldPreviewPageSize.height * fieldCanvasHeightScale}`
    : `${8.5 * fieldCanvasWidthScale} / ${11 * fieldCanvasHeightScale}`;

  useEffect(() => {
    if (!selectedDocuments.length) {
      setActiveDocumentId("");
      return;
    }
    if (!selectedDocuments.some((document) => document._id === activeDocumentId)) {
      setActiveDocumentId(selectedDocuments[0]._id);
      setFieldPreviewPage(1);
    }
  }, [activeDocumentId, selectedDocuments]);

  useEffect(() => {
    setDocumentFieldsById((current) => {
      const next: Record<string, SignatureField[]> = {};
      selectedDocuments.forEach((document) => {
        next[document._id] = current[document._id] || normalizeDocumentFields(document, signers);
      });
      return next;
    });
  }, [selectedDocuments, signers]);

  useEffect(() => {
    const validKeys = new Set(signers.map((signer) => signer.key));
    if (!validKeys.has(placementSignerKey)) {
      setPlacementSignerKey(signers[0]?.key || "candidate-primary");
    }

    setDocumentFieldsById((current) => {
      const next: Record<string, SignatureField[]> = {};
      Object.entries(current).forEach(([documentId, fields]) => {
        next[documentId] = fields.map((field) => {
          const signer = field.signerKey && validKeys.has(field.signerKey)
            ? signers.find((item) => item.key === field.signerKey)
            : signers[0];
          return {
            ...field,
            signerKey: signer?.key || "candidate-primary",
            role: signer?.role || field.role || "candidate",
          };
        });
      });
      return next;
    });
  }, [placementSignerKey, signers]);

  useEffect(() => {
    if (!activeDocument?._id) {
      setFieldPreviewBlob(null);
      return;
    }

    let cancelled = false;
    async function loadPreview() {
      try {
        setFieldPreviewLoading(true);
        setFieldPreviewError("");
        const blob = await getDocumentPreviewBlob(activeDocument!._id);
        if (!cancelled) setFieldPreviewBlob(blob);
      } catch (error: any) {
        if (!cancelled) {
          setFieldPreviewBlob(null);
          setFieldPreviewError(error.message || "Failed to load document preview");
        }
      } finally {
        if (!cancelled) setFieldPreviewLoading(false);
      }
    }

    loadPreview();
    return () => {
      cancelled = true;
    };
  }, [activeDocument?._id, activeDocument?.pdfSnapshot?.renderedAt, activeDocument?.updatedAt]);

  const handlePreviewPageCount = useCallback((count: number) => {
    setFieldPreviewPageCount(count);
    setFieldPreviewPage((page) => Math.max(1, Math.min(page, count)));
  }, []);

  const handlePreviewPageRendered = useCallback((page: { width: number; height: number }) => {
    setFieldPreviewPageSize({ width: page.width, height: page.height });
  }, []);

  function visiblePageFieldRect(width: number, height: number) {
    const page = pageRef.current?.getBoundingClientRect();
    if (!page || page.width <= 0 || page.height <= 0 || typeof window === "undefined") {
      return clampFieldRect({ x: 0.12, y: 0.12, width, height });
    }

    const visibleLeft = Math.max(page.left, 0);
    const visibleRight = Math.min(page.right, window.innerWidth);
    const visibleTop = Math.max(page.top, 0);
    const visibleBottom = Math.min(page.bottom, window.innerHeight);
    const centerX = visibleRight > visibleLeft
      ? (visibleLeft + visibleRight) / 2
      : Math.max(page.left, Math.min(page.right, window.innerWidth / 2));
    const centerY = visibleBottom > visibleTop
      ? (visibleTop + visibleBottom) / 2
      : Math.max(page.top, Math.min(page.bottom, window.innerHeight / 2));
    const fieldsOnPage = activeDocumentFields.filter((field) => field.page === fieldPreviewPage).length;
    const stagger = (fieldsOnPage % 4) * Math.min(height + 0.012, 0.055);

    return clampFieldRect({
      x: (centerX - page.left) / page.width - width / 2,
      y: (centerY - page.top) / page.height - height / 2 + stagger,
      width,
      height,
    });
  }

  function setCandidateSelection(nextIds: string[], pool: NewHire[] = []) {
    const known = new Map([...pickedPeople, ...candidates, ...pool].map((person) => [person._id, person]));
    const people = [...new Set(nextIds)].map((id) => known.get(id)).filter(Boolean) as NewHire[];
    setSelectedCandidateIds(people.map((person) => person._id));
    setPickedPeople(people);
    setSelectedCandidate(people[0] || null);
  }

  function toggleCandidate(person: NewHire) {
    setCandidateSelection(selectedCandidateIds.includes(person._id)
      ? selectedCandidateIds.filter((id) => id !== person._id)
      : [...selectedCandidateIds, person._id]);
  }

  function toggleVisibleCandidates() {
    const visibleIds = candidates.map((candidate) => candidate._id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedCandidateIds.includes(id));
    const nextIds = allSelected
      ? selectedCandidateIds.filter((id) => !visibleIds.includes(id))
      : [...selectedCandidateIds, ...visibleIds];
    setCandidateSelection(nextIds);
  }

  function toggleDocument(id: string) {
    setSelectedDocumentIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function chooseDocumentUpload(file?: File | null) {
    if (!file) {
      setDocumentUploadFile(null);
      return;
    }

    const allowedTypes = new Set([
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]);
    const allowedExtension = /\.(pdf|docx)$/i.test(file.name);
    if (!allowedTypes.has(file.type) && !allowedExtension) {
      toast.error("Upload a PDF or DOCX document");
      return;
    }

    setDocumentUploadFile(file);
    if (!documentUploadTitle.trim()) {
      setDocumentUploadTitle(file.name.replace(/\.[^/.]+$/, ""));
    }
  }

  async function uploadDocumentDuringStart() {
    if (!documentUploadFile) {
      toast.error("Choose a PDF or DOCX document first");
      return;
    }

    try {
      setDocumentUploading(true);
      const formData = new FormData();
      formData.append("document", documentUploadFile);
      formData.append("title", documentUploadTitle.trim() || documentUploadFile.name.replace(/\.[^/.]+$/, ""));

      const uploadedDocument = await uploadDocument(formData);
      setDocuments((current) => {
        const withoutDuplicate = current.filter((document) => document._id !== uploadedDocument._id);
        return [uploadedDocument, ...withoutDuplicate];
      });
      setSelectedDocumentIds((current) => (
        current.includes(uploadedDocument._id) ? current : [...current, uploadedDocument._id]
      ));
      setActiveDocumentId(uploadedDocument._id);
      setDocumentUploadFile(null);
      setDocumentUploadTitle("");
      if (documentUploadInputRef.current) documentUploadInputRef.current.value = "";
      toast.success("Document uploaded and added to this packet");
    } catch (error: any) {
      toast.error(error.message || "Failed to upload document");
    } finally {
      setDocumentUploading(false);
    }
  }

  function updateCandidateFormField(id: string, patch: Partial<OnboardingFormField>) {
    setCandidateFormFields((current) => current.map((field) => {
      if (field.id !== id) return field;
      const next = { ...field, ...patch };
      if (patch.label !== undefined && (!field.key || field.key.startsWith("newField") || field.label === field.key)) {
        next.key = formFieldKey(patch.label, field.key);
      }
      if (patch.type && ["bank_account", "routing_number", "tax_id"].includes(patch.type)) {
        next.sensitive = true;
      }
      if (patch.type && ["file", "image"].includes(patch.type)) {
        next.sensitive = false;
      }
      return next;
    }));
  }

  function addCandidateFormField(type: OnboardingFormField["type"] = "text") {
    setCandidateFormFields((current) => orderCandidateFormFields([
      ...current,
      newCandidateFormField(type, (current.length + 1) * 10),
    ]));
  }

  function removeCandidateFormField(id: string) {
    setCandidateFormFields((current) => orderCandidateFormFields(current.filter((field) => field.id !== id)));
  }

  function moveCandidateFormField(id: string, direction: -1 | 1) {
    setCandidateFormFields((current) => {
      const index = current.findIndex((field) => field.id === id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return orderCandidateFormFields(next);
    });
  }

  function resetCandidateFormFields() {
    if (!candidateFormDefaults) return;
    setCandidateFormTitle(candidateFormDefaults.title || "");
    setCandidateFormDescription(candidateFormDefaults.description || "");
    setCandidateFormFields(orderCandidateFormFields(candidateFormDefaults.fields || []));
  }

  function moveSelectedDocument(id: string, direction: -1 | 1) {
    setSelectedDocumentIds((current) => {
      const index = current.indexOf(id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  }

  function applyPacketTemplate(templateId: string) {
    setSelectedPacketTemplateId(templateId);
    const template = packetTemplates.find((item) => item._id === templateId);
    if (!template) return;
    const nextDocumentIds = (template.documents || [])
      .map((document) => typeof document === "string" ? document : document._id)
      .filter(Boolean);
    if (nextDocumentIds.length) {
      setSelectedDocumentIds(nextDocumentIds);
      toast.info(`${nextDocumentIds.length} document(s) selected from packet template`);
    }
  }

  function addManualSigner() {
    setManualSigners((current) => [
      ...current,
      {
        key: signerKey("internal"),
        role: "internal",
        name: "",
        email: "",
        order: current.length + 2,
        source: "manual",
      },
    ]);
  }

  function addRecruiterSigner(memberId = selectedMemberId) {
    const member = recruiterMembers.find((item) => item._id === memberId);
    if (!member) {
      toast.error("Choose a colleague first");
      return;
    }

    const email = memberEmail(member).trim().toLowerCase();
    if (signers.some((signer) => signer.email.trim().toLowerCase() === email)) {
      toast.error("That signer is already added");
      return;
    }

    setManualSigners((current) => [
      ...current,
      {
        key: signerKey("internal-member"),
        role: "internal",
        name: memberName(member),
        email,
        order: current.length + 2,
        source: "member",
        memberId: member._id,
        roleLabel: memberRoleLabel(member.role),
      },
    ]);
    setSelectedMemberId("");
  }

  function updateManualSigner(key: string, patch: Partial<WizardSigner>) {
    setManualSigners((current) => current.map((signer) => signer.key === key ? { ...signer, ...patch } : signer));
  }

  function removeManualSigner(key: string) {
    setManualSigners((current) => current.filter((signer) => signer.key !== key));
  }

  function updateActiveDocumentFields(updater: (fields: SignatureField[]) => SignatureField[]) {
    if (!activeDocument) return;
    setDocumentFieldsById((current) => ({
      ...current,
      [activeDocument._id]: updater(current[activeDocument._id] || []),
    }));
  }

  function updateField(id: string, patch: Partial<SignatureField>) {
    updateActiveDocumentFields((fields) => fields.map((field) => field.id === id ? { ...field, ...patch } : field));
  }

  function updateFieldRect(id: string, patch: Partial<Pick<SignatureField, "x" | "y" | "width" | "height">>) {
    updateActiveDocumentFields((fields) => fields.map((field) => {
      if (field.id !== id) return field;
      return {
        ...field,
        ...clampFieldRect({
          x: patch.x ?? field.x,
          y: patch.y ?? field.y,
          width: patch.width ?? field.width,
          height: patch.height ?? field.height,
        }),
      };
    }));
  }

  function removeField(id: string) {
    updateActiveDocumentFields((fields) => fields.filter((field) => field.id !== id));
    if (activeFieldId === id) setActiveFieldId("");
  }

  function addPlacementField(typeOverride?: SignatureField["type"], patch: Partial<SignatureField> = {}) {
    if (!activeDocument) return;
    const fieldType = typeOverride || placementFieldType;
    const signer = fieldType === "image"
      ? signers.find((item) => item.role === "candidate") || signers[0]
      : signers.find((item) => item.key === placementSignerKey) || signers[0];
    if (!signer) {
      toast.error("Add a signer first");
      return;
    }

    const base = newSignatureField(signer.role);
    const defaultWidth = fieldType === "signature" ? 0.32 : fieldType === "image" ? 0.26 : fieldType === "text" && patch.multiline ? 0.55 : fieldType === "text" ? 0.3 : 0.22;
    const defaultHeight = fieldType === "signature" ? 0.08 : fieldType === "image" ? 0.16 : fieldType === "text" && patch.multiline ? 0.16 : 0.05;
    const width = patch.width ?? defaultWidth;
    const height = patch.height ?? defaultHeight;
    const rect = visiblePageFieldRect(width, height);
    const field: SignatureField = {
      ...base,
      id: `${signer.key}-${fieldType}-${Date.now()}`,
      signerKey: signer.key,
      role: signer.role,
      type: fieldType,
      label: fieldLabel(signer, fieldType),
      placeholder: fieldType === "text" && signer.role === "candidate" ? "Type your response here" : fieldType === "image" && signer.role === "candidate" ? "Upload image here" : "",
      multiline: false,
      page: fieldPreviewPage,
      x: patch.x ?? rect.x,
      y: patch.y ?? rect.y,
      width,
      height,
      required: true,
      ...patch,
    };
    updateActiveDocumentFields((fields) => [...fields, field]);
    setActiveFieldId(field.id);
  }

  function onMovePointerDown(event: PointerEvent<HTMLDivElement>, field: SignatureField) {
    const page = pageRef.current?.getBoundingClientRect();
    if (!page) return;
    event.preventDefault();
    const fieldLeft = field.x * page.width;
    const fieldTop = field.y * page.height;
    setInteraction({
      mode: "move",
      id: field.id,
      dx: event.clientX - page.left - fieldLeft,
      dy: event.clientY - page.top - fieldTop,
    });
    setActiveFieldId(field.id);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onResizePointerDown(event: PointerEvent<HTMLSpanElement>, field: SignatureField, handle: FieldResizeHandle) {
    event.preventDefault();
    event.stopPropagation();
    setActiveFieldId(field.id);
    setInteraction({
      mode: "resize",
      id: field.id,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      startField: field,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!interaction) return;
    const page = pageRef.current?.getBoundingClientRect();
    if (!page) return;

    if (interaction.mode === "move") {
      const field = activeDocumentFields.find((item) => item.id === interaction.id);
      if (!field) return;
      updateFieldRect(interaction.id, {
        x: (event.clientX - page.left - interaction.dx) / page.width,
        y: (event.clientY - page.top - interaction.dy) / page.height,
      });
      return;
    }

    const dx = (event.clientX - interaction.startX) / page.width;
    const dy = (event.clientY - interaction.startY) / page.height;
    const start = interaction.startField;
    let x = start.x;
    let y = start.y;
    let width = start.width;
    let height = start.height;

    if (interaction.handle.includes("e")) width = start.width + dx;
    if (interaction.handle.includes("s")) height = start.height + dy;
    if (interaction.handle.includes("w")) {
      x = start.x + dx;
      width = start.width - dx;
      if (width < MIN_FIELD_WIDTH) {
        width = MIN_FIELD_WIDTH;
        x = start.x + start.width - MIN_FIELD_WIDTH;
      }
    }
    if (interaction.handle.includes("n")) {
      y = start.y + dy;
      height = start.height - dy;
      if (height < MIN_FIELD_HEIGHT) {
        height = MIN_FIELD_HEIGHT;
        y = start.y + start.height - MIN_FIELD_HEIGHT;
      }
    }

    if (x < 0) {
      width += x;
      x = 0;
    }
    if (y < 0) {
      height += y;
      y = 0;
    }
    if (x + width > 1) width = 1 - x;
    if (y + height > 1) height = 1 - y;

    updateFieldRect(interaction.id, { x, y, width, height });
  }

  function canOpenStep(target: WizardStep) {
    if (target === "candidate") return true;
    if (!selectedCandidateCount) return false;
    if (target === "details") return true;
    if (target === "documents") return candidateFormFields.length > 0;
    if (!candidateFormFields.length) return false;
    // With no documents to sign there is nobody to sign them.
    return target === "send" || selectedDocumentIds.length > 0;
  }

  function continueFromDetails() {
    if (!candidateFormFields.length) {
      toast.error("Add at least one field or reset to defaults");
      return;
    }
    setStep("documents");
  }

  function continueFromDocuments() {
    setStep(selectedDocumentIds.length ? "signers" : "send");
  }

  function continueFromSigners() {
    const missingEmail = signers.some((signer) => !(signer.locked && signer.role === "candidate") && !signer.email.trim());
    if (missingEmail) {
      toast.error("Every signer needs an email address");
      return;
    }
    setStep("fields");
  }

  async function submit() {
    if (!selectedCandidateCount) return toast.error("Choose at least one new hire");
    if (!selectedCandidates.length) return toast.error("The people you chose are not loaded");
    if (selectedCandidates.length !== selectedCandidateCount) {
      return toast.error("Some of the people you chose are still loading. Try again in a moment.");
    }

    try {
      setSubmitting(true);
      const createdEnvelopeIds: string[] = [];
      const label = "Onboarding";
      const lowerLabel = label.toLowerCase();

      for (const candidate of selectedCandidates) {
        const candidateDisplayName = candidateName(candidate);
        const customTitle = title.trim();
        const onboardingTitle = selectedCandidateCount === 1
          ? customTitle || `${candidateDisplayName} ${lowerLabel}`
          : `${candidateDisplayName} ${lowerLabel}`;
        const envelopeTitle = selectedCandidateCount === 1
          ? customTitle || `${candidateDisplayName} ${lowerLabel} packet`
          : customTitle
            ? `${candidateDisplayName} - ${customTitle}`
            : `${candidateDisplayName} ${lowerLabel} packet`;
        const onboardingResult = await startOnboarding(candidate._id, {
          title: onboardingTitle,
          notes,
          templateId: selectedPacketTemplateId === "none" ? undefined : selectedPacketTemplateId,
          processType,
          candidateForm: {
            title: candidateFormTitle.trim() || `Onboarding details`,
            description: candidateFormDescription.trim(),
            fields: orderCandidateFormFields(candidateFormFields),
          },
        });

        if (!selectedDocumentIds.length) continue;

        const actualCandidateSigner: WizardSigner = {
          key: "candidate-primary",
          role: "candidate",
          name: candidateDisplayName,
          email: candidate.email || "",
          order: 1,
          locked: true,
          source: "candidate",
        };

        const signersForCandidate = signers.map((signer) => (
          signer.locked && signer.role === "candidate"
            ? actualCandidateSigner
            : {
                key: signer.key,
                role: signer.role,
                name: signer.name,
                email: signer.email,
                order: signer.order,
              }
        ));

        const documentFieldsForCandidate = Object.fromEntries(selectedDocumentIds.map((id) => [
          id,
          (documentFieldsById[id] || []).map((field) => (
            field.signerKey === "candidate-primary"
              ? { ...field, role: "candidate" as const, label: fieldLabel(actualCandidateSigner, field.type) }
              : field
          )),
        ]));

        const envelope = await createEnvelope({
          onboardingId: onboardingResult.data._id,
          documentIds: selectedDocumentIds,
          title: envelopeTitle,
          message,
          signers: signersForCandidate,
          documentFields: documentFieldsForCandidate,
        });
        if (sendingNow) {
          await sendEnvelope(envelope._id);
        }
        createdEnvelopeIds.push(envelope._id);
      }

      if (selectedDocumentIds.length > 0) {
        toast.success(
          selectedCandidateCount > 1
            ? `${selectedCandidateCount} ${lowerLabel} packets ${sendingNow ? "created and sent" : "created as drafts"}`
            : sendingNow ? `${label} started and sent` : `${label} draft created`
        );
        if (selectedCandidateCount === 1 && createdEnvelopeIds.length === 1) {
          window.location.href = `/people-transitions/envelopes/${createdEnvelopeIds[0]}`;
          return;
        }
        window.location.href = "/people-transitions";
        return;
      }

      toast.success(selectedCandidateCount > 1 ? `${selectedCandidateCount} ${lowerLabel} records started` : `${label} started`);
      window.location.href = "/people-transitions";
    } catch (error: any) {
      toast.error(error.message || "Failed to start transition");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-screen-2xl px-4 py-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <Button type="button" variant="ghost" className="-ml-3 mb-2" onClick={onBack}><ArrowLeft className="h-4 w-4" /> Choose another process</Button>
            <h1 className="text-2xl font-semibold text-suite-ink">Onboard a new hire</h1>
            <p className="mt-2 text-sm text-slate-600">They get an email with a private link, fill in their own details, and you approve before they become an employee.</p>
          </div>
          <div className="hidden gap-2 xl:flex">
            {steps.map((item, index) => (
              <button
                key={item.key}
                type="button"
                disabled={!canOpenStep(item.key)}
                onClick={() => canOpenStep(item.key) && setStep(item.key)}
                className={`rounded-md border px-3 py-2 text-sm ${step === item.key ? "border-blue-500 bg-blue-50 text-blue-700" : "bg-white text-slate-600 disabled:cursor-not-allowed disabled:opacity-50"}`}
              >
                {index + 1}. {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:hidden">
          {steps.map((item, index) => (
            <button
              key={item.key}
              type="button"
              disabled={!canOpenStep(item.key)}
              onClick={() => canOpenStep(item.key) && setStep(item.key)}
              className={`min-w-0 rounded-md border px-3 py-2 text-left text-sm ${step === item.key ? "border-blue-500 bg-blue-50 text-blue-700" : "bg-white text-slate-600 disabled:cursor-not-allowed disabled:opacity-50"}`}
            >
              <span className="block truncate">{index + 1}. {item.label}</span>
            </button>
          ))}
        </div>

        {step === "candidate" && (
          <section className="rounded-lg border border-suite-line bg-suite-surface">
            <div className="flex flex-col gap-3 border-b border-suite-line p-5 md:flex-row md:items-end md:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-suite-ink">New hires</h2>
                <p className="mt-0.5 text-sm text-suite-muted">People who accepted an offer and have not started onboarding.</p>
              </div>
              <div className="md:w-72">
                <Label htmlFor="new-hire-search">Find a new hire</Label>
                <div className="relative mt-1.5">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-suite-subtle" />
                  <Input id="new-hire-search" value={candidateSearch} onChange={(event) => setCandidateSearch(event.target.value)} placeholder="Name, email or job" className="pl-9" />
                </div>
              </div>
            </div>
            <div className="p-5">
              {leftOut > 0 && (
                <p role="status" className="mb-4 rounded-lg border border-suite-warning/40 bg-suite-warning-soft px-4 py-3 text-sm text-suite-warning">
                  {leftOut === 1 ? "1 person you chose is" : `${leftOut} people you chose are`} not listed because they have not accepted an offer, or their onboarding has already started. Record an accepted offer on the candidate&rsquo;s page first.
                </p>
              )}
              {newHiresLoading && candidates.length === 0 ? (
                <div role="status" className="flex items-center gap-3 py-8 text-sm text-suite-muted"><BusyMark /> Loading new hires</div>
              ) : candidates.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="font-medium text-suite-ink">{candidateSearch.trim() ? "No new hire matches that search" : "No new hires are waiting"}</p>
                  <p className="mx-auto mt-1 max-w-prose text-sm text-suite-muted">When a candidate accepts an offer, record it on their page in Recruiter and they appear here.</p>
                  <Button asChild variant="outline" className="mt-4"><Link href="/candidates">Open candidates</Link></Button>
                </div>
              ) : (
                <div className="max-h-[440px] overflow-auto rounded-lg border border-suite-line">
                  <table className="w-full min-w-[640px] text-sm">
                    <TableHeader className="sticky top-0 z-10 bg-suite-surface-muted">
                      <TableRow>
                        <TableHead className="w-14">
                          <Checkbox checked={candidates.every((person) => selectedCandidateIds.includes(person._id))} onCheckedChange={toggleVisibleCandidates} aria-label="Choose everyone listed" />
                        </TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Job</TableHead>
                        <TableHead>Start date</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {candidates.map((person) => {
                        const selected = selectedCandidateIds.includes(person._id);
                        return (
                          <TableRow key={person._id} aria-selected={selected} onClick={() => toggleCandidate(person)} className={`cursor-pointer ${selected ? "bg-suite-accent-soft" : "hover:bg-suite-surface-muted"}`}>
                            <TableCell>
                              <Checkbox checked={selected} onCheckedChange={() => toggleCandidate(person)} onClick={(event) => event.stopPropagation()} aria-label={`Choose ${candidateName(person)}`} />
                            </TableCell>
                            <TableCell className="font-medium text-suite-ink">{candidateName(person)}</TableCell>
                            <TableCell className="text-suite-muted">{person.email || "No email"}</TableCell>
                            <TableCell className="text-suite-muted">{person.jobAppliedFor?.title || person.position || "Not recorded"}</TableCell>
                            <TableCell className="text-suite-muted">{person.offer?.startDate ? formatDay(person.offer.startDate) : "Not agreed"}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </table>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-suite-line p-5">
              <p className="text-sm text-suite-muted">{selectedCandidateCount ? `${selectedCandidateCount} chosen` : "Choose at least one person"}</p>
              <Button disabled={!selectedCandidateCount} onClick={() => setStep("details")}>Continue</Button>
            </div>
          </section>
        )}

        {step === "details" && (
          <section className="rounded-md border bg-white">
            <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-950">Details to collect</h2>
                <p className="text-sm text-slate-500">Select the data, payroll, file and image fields the new hire must complete.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => addCandidateFormField("text")}>
                  <Plus className="h-4 w-4" />
                  Add field
                </Button>
                <Button type="button" variant="outline" onClick={() => addCandidateFormField("image")}>
                  <ImageIcon className="h-4 w-4" />
                  Add image
                </Button>
                <Button type="button" variant="outline" onClick={resetCandidateFormFields} disabled={!candidateFormDefaults || candidateFormDefaultsLoading}>
                  Reset
                </Button>
              </div>
            </div>

            <div className="grid gap-4 border-b p-4 lg:grid-cols-2">
              <div className="space-y-2">
                <Label>Form title</Label>
                <Input value={candidateFormTitle} onChange={(event) => setCandidateFormTitle(event.target.value)} placeholder={`Onboarding details`} />
              </div>
              <div className="space-y-2">
                <Label>Description</Label>
                <Input value={candidateFormDescription} onChange={(event) => setCandidateFormDescription(event.target.value)} placeholder="Details the new hire completes in the portal" />
              </div>
            </div>

            <div className="divide-y">
              {candidateFormDefaultsLoading ? (
                <div className="p-4 text-sm text-slate-500">Loading fields...</div>
              ) : candidateFormFields.length ? (
                candidateFormFields.map((field, index) => (
                  <div key={field.id} className="grid gap-3 p-4 lg:grid-cols-[40px_minmax(180px,1.2fr)_180px_140px_140px_120px] lg:items-end">
                    <div className="flex gap-1 lg:block">
                      <Button type="button" variant="ghost" size="icon" disabled={index === 0} onClick={() => moveCandidateFormField(field.id, -1)} aria-label={`Move ${field.label} up`}>
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" disabled={index === candidateFormFields.length - 1} onClick={() => moveCandidateFormField(field.id, 1)} aria-label={`Move ${field.label} down`}>
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="space-y-2">
                      <Label>Field</Label>
                      <Input value={field.label} onChange={(event) => updateCandidateFormField(field.id, { label: event.target.value })} />
                    </div>
                    <div className="space-y-2">
                      <Label>Type</Label>
                      <Select value={field.type} onValueChange={(value: OnboardingFormField["type"]) => updateCandidateFormField(field.id, { type: value })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {candidateFormFieldTypeOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <label className="flex h-10 items-center gap-2 rounded-md border px-3 text-sm">
                      <Checkbox checked={Boolean(field.required)} onCheckedChange={(checked) => updateCandidateFormField(field.id, { required: Boolean(checked) })} />
                      Required
                    </label>
                    <label className="flex h-10 items-center gap-2 rounded-md border px-3 text-sm">
                      <Checkbox
                        checked={Boolean(field.sensitive)}
                        disabled={field.type === "file" || field.type === "image"}
                        onCheckedChange={(checked) => updateCandidateFormField(field.id, { sensitive: Boolean(checked) })}
                      />
                      Sensitive
                    </label>
                    <Button type="button" variant="destructive" onClick={() => removeCandidateFormField(field.id)}>
                      <Trash2 className="h-4 w-4" />
                      Remove
                    </Button>
                    <div className="lg:col-start-2 lg:col-span-5">
                      <Input
                        value={field.helpText || ""}
                        onChange={(event) => updateCandidateFormField(field.id, { helpText: event.target.value })}
                        placeholder={`${formFieldTypeLabel(field.type)} helper text shown to the new hire`}
                      />
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-4 text-sm text-slate-500">No fields selected. Add a field or reset to defaults.</div>
              )}
            </div>

            <div className="flex justify-between border-t p-4">
              <Button variant="outline" onClick={() => setStep("candidate")}>Back</Button>
              <Button onClick={continueFromDetails}>Continue</Button>
            </div>
          </section>
        )}

        {step === "documents" && (
          <section className="rounded-md border bg-white">
            <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-950">Documents</h2>
                <p className="text-sm text-slate-500">Choose the documents that will receive signer fields.</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Select value={selectedPacketTemplateId} onValueChange={applyPacketTemplate}>
                  <SelectTrigger className="w-full sm:w-72">
                    <SelectValue placeholder="Packet template" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No packet template</SelectItem>
                    {packetTemplates.map((template) => (
                      <SelectItem key={template._id} value={template._id}>
                        {template.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button asChild variant="outline">
                  <Link href="/people-transitions/documents/new"><FileText className="h-4 w-4" /> Build in library</Link>
                </Button>
              </div>
            </div>
            <div className="border-b p-4">
              <div className="rounded-md border bg-slate-50 p-3">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-slate-950">Upload document</div>
                    <p className="text-xs text-slate-500">Add a PDF or DOCX directly to this packet, then place fields in the next steps. PDFs keep the exact final layout.</p>
                  </div>
                  {documentUploadFile && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setDocumentUploadFile(null);
                        if (documentUploadInputRef.current) documentUploadInputRef.current.value = "";
                      }}
                    >
                      Clear
                    </Button>
                  )}
                </div>
                <div className="mt-3 grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)_auto]">
                  <Input
                    value={documentUploadTitle}
                    onChange={(event) => setDocumentUploadTitle(event.target.value)}
                    placeholder="Document title"
                  />
                  <input
                    ref={documentUploadInputRef}
                    type="file"
                    accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx"
                    className="hidden"
                    onChange={(event) => chooseDocumentUpload(event.target.files?.[0])}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => documentUploadInputRef.current?.click()}
                    disabled={documentUploading}
                    className="justify-start"
                  >
                    <Upload className="h-4 w-4" />
                    <span className="truncate">{documentUploadFile ? documentUploadFile.name : "Choose file"}</span>
                  </Button>
                  <Button type="button" onClick={uploadDocumentDuringStart} disabled={!documentUploadFile || documentUploading}>
                    {documentUploading ? <BusyMark className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                    Add to packet
                  </Button>
                </div>
                <p className="mt-2 text-xs text-slate-500">DOCX uploads use server-side LibreOffice conversion and keep the document page setup, including A4, instead of rebuilding from text.</p>
              </div>
            </div>
            {selectedDocuments.length > 0 && (
              <div className="border-b bg-slate-50 px-4 py-3">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-950">Signing order</div>
                    <p className="text-xs text-slate-500">Candidates complete documents from top to bottom.</p>
                  </div>
                </div>
                <div className="grid gap-2">
                  {selectedDocuments.map((document, index) => (
                    <div key={document._id} className="flex items-center justify-between gap-3 rounded-md border bg-white px-3 py-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-950">{index + 1}. {document.title}</div>
                        <div className="text-xs text-slate-500">{documentFieldsById[document._id]?.length || document.signatureFields?.length || 0} field(s)</div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          disabled={index === 0}
                          onClick={() => moveSelectedDocument(document._id, -1)}
                          aria-label={`Move ${document.title} up`}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          disabled={index === selectedDocuments.length - 1}
                          onClick={() => moveSelectedDocument(document._id, 1)}
                          aria-label={`Move ${document.title} down`}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
              {documents.map((document) => {
                const selected = selectedDocumentIds.includes(document._id);
                return (
                  <div
                    key={document._id}
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleDocument(document._id)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      toggleDocument(document._id);
                    }}
                    className={`rounded-md border p-4 text-left ${selected ? "border-blue-500 bg-blue-50" : "bg-white hover:bg-slate-50"}`}
                  >
                    <div className="mb-3 flex items-start justify-between gap-2">
                      <div className="font-semibold text-slate-950">{document.title}</div>
                      <span onClick={(event) => event.stopPropagation()}>
                        <Checkbox checked={selected} onCheckedChange={() => toggleDocument(document._id)} />
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <OnboardingStatusBadge status={document.status} />
                      <span className="text-xs text-slate-500">{document.signatureFields?.length || 0} saved fields</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between border-t p-4">
              <Button variant="outline" onClick={() => setStep("details")}>Back</Button>
              <Button onClick={continueFromDocuments}>Continue</Button>
            </div>
          </section>
        )}

        {step === "signers" && (
          <section className="rounded-md border bg-white">
            <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-950">Signers</h2>
                <p className="text-sm text-slate-500">Choose colleagues who must sign, or add someone by hand, before placing fields.</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Select value={selectedMemberId || undefined} onValueChange={setSelectedMemberId}>
                  <SelectTrigger className="w-full sm:w-72">
                    <SelectValue placeholder={recruiterMembers.length ? "Choose a colleague" : "No colleagues found"} />
                  </SelectTrigger>
                  <SelectContent>
                    {recruiterMembers.map((member) => (
                      <SelectItem key={member._id} value={member._id}>
                        {memberName(member)} - {memberRoleLabel(member.role)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="button" variant="outline" onClick={() => addRecruiterSigner()} disabled={!selectedMemberId}>
                  <UserPlus className="h-4 w-4" />
                  Add colleague
                </Button>
                <Button type="button" onClick={addManualSigner}>
                  <Plus className="h-4 w-4" />
                  Add manual
                </Button>
              </div>
            </div>
            <div className="p-4">
              <div className="overflow-hidden rounded-md border">
                <table className="w-full min-w-[820px] text-sm">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">Order</TableHead>
                      <TableHead>Signer</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead className="w-36">Type</TableHead>
                      <TableHead className="w-20 text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {signers.map((signer) => {
                      const detailsLocked = signer.locked || signer.source === "member";
                      return (
                        <TableRow key={signer.key}>
                          <TableCell>
                            <Input
                              type="number"
                              min="1"
                              value={signer.order}
                              disabled={signer.locked}
                              onChange={(event) => updateManualSigner(signer.key, { order: Number(event.target.value) || signer.order })}
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              value={signer.name}
                              disabled={detailsLocked}
                              placeholder="Signer name"
                              onChange={(event) => updateManualSigner(signer.key, { name: event.target.value })}
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              type="email"
                              value={signer.email}
                              disabled={detailsLocked}
                              placeholder="name@example.com"
                              onChange={(event) => updateManualSigner(signer.key, { email: event.target.value })}
                            />
                          </TableCell>
                          <TableCell>
                            <span className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium capitalize text-slate-600">
                              {signer.role === "candidate" ? "New hire" : signer.source === "member" ? signer.roleLabel || "Colleague" : "Added by hand"}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            {!signer.locked && (
                              <Button type="button" variant="ghost" size="icon" onClick={() => removeManualSigner(signer.key)}>
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </table>
              </div>
            </div>
            <div className="flex justify-between border-t p-4">
              <Button variant="outline" onClick={() => setStep("documents")}>Back</Button>
              <Button onClick={continueFromSigners}>Continue to field placement</Button>
            </div>
          </section>
        )}

        {step === "fields" && (
          <section className="rounded-md border bg-white">
            <div className="grid gap-0 lg:grid-cols-[220px_minmax(0,1fr)] 2xl:grid-cols-[240px_minmax(0,1fr)_330px]">
              <aside className="border-b p-4 lg:border-b-0 lg:border-r">
                <h2 className="text-lg font-semibold text-slate-950">Documents</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">Field placement follows the signing order.</p>
                <div className="mt-4 grid gap-2">
                  {selectedDocuments.map((document, index) => (
                    <button
                      key={document._id}
                      type="button"
                      onClick={() => {
                        setActiveDocumentId(document._id);
                        setFieldPreviewPage(1);
                        setActiveFieldId("");
                      }}
                      className={`w-full min-w-0 rounded-md border p-3 text-left text-sm ${activeDocument?._id === document._id ? "border-blue-500 bg-blue-50" : "hover:bg-slate-50"}`}
                    >
                      <div className="min-w-0 break-words font-medium leading-5 text-slate-950">{index + 1}. {document.title}</div>
                      <div className="text-xs text-slate-500">{documentFieldsById[document._id]?.length || 0} fields</div>
                    </button>
                  ))}
                </div>
              </aside>

              <main className="min-w-0 p-3 sm:p-4">
                <div className="mb-3 flex flex-col gap-3">
                  <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                    <div className="text-sm font-medium text-slate-700">Page {fieldPreviewPage} of {fieldPreviewPageCount}</div>
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                      <Button type="button" variant={fieldCanvasMode === "edit" ? "default" : "outline"} size="sm" onClick={() => setFieldCanvasMode("edit")}>
                        <MousePointer2 className="h-4 w-4" />
                        Edit
                      </Button>
                      <Button type="button" variant={fieldCanvasMode === "preview" ? "default" : "outline"} size="sm" onClick={() => setFieldCanvasMode("preview")}>
                        <Eye className="h-4 w-4" />
                        Preview
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={fieldPreviewPage <= 1} onClick={() => setFieldPreviewPage((page) => Math.max(1, page - 1))}>
                      <ChevronLeft className="h-4 w-4" />
                      Previous
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={fieldPreviewPage >= fieldPreviewPageCount} onClick={() => setFieldPreviewPage((page) => Math.min(fieldPreviewPageCount, page + 1))}>
                      Next
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                    <div className="h-6 w-px bg-slate-200" />
                    <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasZoom((value) => clampUnit(value - 0.1, 0.35, 2.5))}>
                      <ZoomOut className="h-4 w-4" />
                    </Button>
                    <span className="w-12 text-center text-xs font-medium text-slate-600">{Math.round(fieldCanvasZoom * 100)}%</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasZoom((value) => clampUnit(value + 0.1, 0.35, 2.5))}>
                      <ZoomIn className="h-4 w-4" />
                    </Button>
                    <div className="flex items-center gap-1 text-xs text-slate-600">
                      <span>Width</span>
                      <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasWidthScale((value) => clampUnit(value - 0.05, 0.35, 2.5))}>-</Button>
                      <Input
                        type="number"
                        min="35"
                        max="250"
                        value={Math.round(fieldCanvasWidthScale * 100)}
                        onChange={(event) => setFieldCanvasWidthScale((current) => displayScaleFromPercent(event.target.value, current))}
                        className="h-8 w-20"
                      />
                      <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasWidthScale((value) => clampUnit(value + 0.05, 0.35, 2.5))}>+</Button>
                    </div>
                    <div className="flex items-center gap-1 text-xs text-slate-600">
                      <span>Height</span>
                      <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasHeightScale((value) => clampUnit(value - 0.05, 0.35, 2.5))}>-</Button>
                      <Input
                        type="number"
                        min="35"
                        max="250"
                        value={Math.round(fieldCanvasHeightScale * 100)}
                        onChange={(event) => setFieldCanvasHeightScale((current) => displayScaleFromPercent(event.target.value, current))}
                        className="h-8 w-20"
                      />
                      <Button type="button" variant="outline" size="sm" onClick={() => setFieldCanvasHeightScale((value) => clampUnit(value + 0.05, 0.35, 2.5))}>+</Button>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setFieldCanvasZoom(1);
                        setFieldCanvasWidthScale(1);
                        setFieldCanvasHeightScale(1);
                      }}
                    >
                      Reset view
                    </Button>
                  </div>
                </div>
                <div className="overflow-auto rounded-md bg-slate-100 p-3">
                  <div
                    ref={pageRef}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => setInteraction(null)}
                    onPointerCancel={() => setInteraction(null)}
                    className="relative mx-auto min-w-[280px] select-none overflow-hidden border bg-white shadow-sm"
                    style={{
                      width: `${fieldCanvasWidthPercent}%`,
                      aspectRatio: fieldCanvasAspectRatio,
                      touchAction: "none",
                    }}
                  >
                  {fieldPreviewLoading ? (
                    <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading document preview...</div>
                  ) : fieldPreviewBlob && activeDocument ? (
                    <PdfPagePreview
                      blob={fieldPreviewBlob}
                      title={activeDocument.title}
                      pageNumber={fieldPreviewPage}
                      onPageCount={handlePreviewPageCount}
                      onPageRendered={handlePreviewPageRendered}
                    />
                  ) : fieldPreviewError ? (
                    <div className="flex h-full items-center justify-center px-8 text-center text-sm text-slate-500">{fieldPreviewError}</div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-sm text-slate-500">Select a document to place fields.</div>
                  )}

                  <div className="pointer-events-none absolute inset-0">
                    {visibleFields.map((field) => {
                      const Icon = fieldIcons[field.type] || Signature;
                      const signer = signers.find((item) => item.key === field.signerKey);
                      return (
                        <div
                          key={field.id}
                          role="button"
                          tabIndex={0}
                          onPointerDown={(event) => {
                            if (fieldCanvasMode === "edit") {
                              onMovePointerDown(event, field);
                              return;
                            }
                            setActiveFieldId(field.id);
                          }}
                          className={`pointer-events-auto absolute flex min-w-0 items-center overflow-hidden rounded border px-1 text-left text-[10px] font-medium leading-tight shadow-sm ${
                            fieldCanvasMode === "preview"
                              ? activeFieldId === field.id
                                ? "border-blue-500 bg-white/70 text-slate-950"
                                : "border-slate-400 bg-white/50 text-slate-800"
                              : activeFieldId === field.id
                                ? "cursor-move border-blue-500 bg-blue-50 text-blue-700"
                                : "cursor-move border-emerald-500 bg-emerald-50 text-emerald-700"
                          }`}
                          style={{
                            left: `${field.x * 100}%`,
                            top: `${field.y * 100}%`,
                            width: `${field.width * 100}%`,
                            height: `${field.height * 100}%`,
                          }}
                        >
                          {fieldCanvasMode === "edit" && <Icon className="h-3 w-3 shrink-0" />}
                          <span className={`${field.multiline || fieldCanvasMode === "preview" ? "whitespace-pre-wrap break-words" : "truncate"}`}>
                            {fieldCanvasMode === "preview" ? fieldPreviewValue(field, signer) : field.label || signer?.name || fieldTypeLabel(field.type)}
                          </span>
                          {fieldCanvasMode === "edit" && activeFieldId === field.id && resizeHandles.map((handle) => (
                            <span
                              key={handle}
                              aria-label={`Resize ${handle}`}
                              data-resize-handle={handle}
                              onPointerDown={(event) => onResizePointerDown(event, field, handle)}
                              className={`absolute h-3 w-3 rounded-sm border border-blue-600 bg-white shadow-sm ${resizeHandleClassNames[handle]}`}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
                </div>
              </main>

              <aside className="border-t p-4 lg:col-span-2 2xl:col-span-1 2xl:border-l 2xl:border-t-0">
                <h2 className="text-lg font-semibold text-slate-950">Fields</h2>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Text fields for the new hire appear as inputs in their portal. Name, email, and date fields are stamped automatically.
                </p>
                <div className="mt-4 space-y-3">
                  <div className="space-y-2">
                    <Label>Signer</Label>
                    <Select value={placementSignerKey} onValueChange={setPlacementSignerKey}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {signers.map((signer) => (
                          <SelectItem key={signer.key} value={signer.key}>{signer.name || signer.email || signer.role}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Field type</Label>
                    <Select value={placementFieldType} onValueChange={(value: SignatureField["type"]) => setPlacementFieldType(value)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="signature">Signature</SelectItem>
                        <SelectItem value="date">Date</SelectItem>
                        <SelectItem value="name">Name</SelectItem>
                        <SelectItem value="email">Email</SelectItem>
                        <SelectItem value="text">New hire text</SelectItem>
                        <SelectItem value="image">New hire image</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Button type="button" className="w-full" onClick={() => addPlacementField()} disabled={!activeDocument || !signers.length}>
                      <Plus className="h-4 w-4" />
                      Add field
                    </Button>
                    <Button type="button" variant="outline" className="w-full" onClick={() => addPlacementField("text")} disabled={!activeDocument || !signers.length}>
                      <Type className="h-4 w-4" />
                      Add new hire text
                    </Button>
                    <Button type="button" variant="outline" className="w-full" onClick={() => addPlacementField("text", { multiline: true, label: "Long response", placeholder: "Type your full response here" })} disabled={!activeDocument || !signers.length}>
                      <Type className="h-4 w-4" />
                      Add long text
                    </Button>
                    <Button type="button" variant="outline" className="w-full" onClick={() => addPlacementField("image")} disabled={!activeDocument || !signers.length}>
                      <ImageIcon className="h-4 w-4" />
                      Add image
                    </Button>
                  </div>
                </div>

                {activeField ? (
                  <div className="mt-5 space-y-4 border-t pt-4">
                    <div className="space-y-2">
                      <Label>Assigned signer</Label>
                      <Select
                        value={activeField.signerKey || placementSignerKey}
                        onValueChange={(value) => {
                          const signer = signers.find((item) => item.key === value);
                          if (!signer) return;
                          if (activeField.type === "image" && signer.role !== "candidate") {
                            toast.error("Image upload fields are completed by the new hire");
                            return;
                          }
                          updateField(activeField.id, {
                            signerKey: signer.key,
                            role: signer.role,
                            label: fieldLabel(signer, activeField.type),
                          });
                        }}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {signers.map((signer) => (
                            <SelectItem key={signer.key} value={signer.key}>{signer.name || signer.email || signer.role}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>Label</Label>
                      <Input value={activeField.label || ""} onChange={(event) => updateField(activeField.id, { label: event.target.value })} />
                      {activeField.type === "text" && activeField.role === "candidate" && (
                        <p className="text-xs leading-5 text-slate-500">The new hire fills this value before signing.</p>
                      )}
                      {activeField.type === "image" && activeField.role === "candidate" && (
                        <p className="text-xs leading-5 text-slate-500">The new hire uploads an image before completing or signing the document.</p>
                      )}
                    </div>
                    {activeField.type === "text" && activeField.role === "candidate" && (
                      <div className="space-y-3 rounded-md border bg-slate-50 p-3">
                        <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                          <input
                            type="checkbox"
                            checked={Boolean(activeField.multiline)}
                            onChange={(event) => updateField(activeField.id, {
                              multiline: event.target.checked,
                              height: event.target.checked ? Math.max(activeField.height, 0.14) : activeField.height,
                            })}
                          />
                          Multiline response
                        </label>
                        <div className="space-y-2">
                          <Label>Placeholder</Label>
                          <Textarea
                            value={activeField.placeholder || ""}
                            onChange={(event) => updateField(activeField.id, { placeholder: event.target.value })}
                            placeholder="Type your response here"
                            className="min-h-20 bg-white"
                          />
                        </div>
                        <p className="text-xs leading-5 text-slate-500">Use multiline for paragraphs, notes, or dotted-line response areas. The new hire will see a textarea, and the stamped PDF will wrap text inside this field.</p>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      {(["x", "y", "width", "height"] as const).map((key) => (
                        <div key={key} className="space-y-2">
                          <Label>{key}</Label>
                          <Input type="number" step="0.001" min="0" max="1" value={activeField[key]} onChange={(event) => updateFieldRect(activeField.id, { [key]: Number(event.target.value) })} />
                        </div>
                      ))}
                    </div>
                    <Button type="button" variant="destructive" className="w-full" onClick={() => removeField(activeField.id)}>
                      <Trash2 className="h-4 w-4" />
                      Remove field
                    </Button>
                  </div>
                ) : (
                  <p className="mt-5 border-t pt-4 text-sm text-slate-500">Select a field on the document to edit it.</p>
                )}
              </aside>
            </div>
            <div className="flex justify-between border-t p-4">
              <Button variant="outline" onClick={() => setStep("signers")}>Back</Button>
              <Button onClick={() => setStep("send")}>Continue</Button>
            </div>
          </section>
        )}

        {step === "send" && (
          <section className="rounded-md border bg-white p-4">
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Packet title</Label>
                  <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={selectedCandidateCount === 1 && selectedCandidate ? `${candidateName(selectedCandidate)} onboarding packet` : `Onboarding packet`} />
                </div>
                <div className="space-y-2">
                  <Label>Internal notes</Label>
                  <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} className="min-h-24" />
                </div>
                <div className="space-y-2">
                  <Label>Message to the new hire</Label>
                  <Textarea value={message} onChange={(event) => setMessage(event.target.value)} className="min-h-24" />
                </div>
                <label className="flex items-center gap-3 rounded-md border p-3 text-sm">
                  <Checkbox checked={sendingNow} onCheckedChange={(checked) => setSendingNow(Boolean(checked))} />
                  Send the packet immediately after creating it
                </label>
              </div>

              <aside className="rounded-md border bg-slate-50 p-4">
                <h2 className="font-semibold text-slate-950">Summary</h2>
                <div className="mt-4 space-y-4 text-sm">
                  <div>
                    <div className="text-xs uppercase text-slate-500">Process</div>
                    <div className="font-medium text-slate-950">Onboarding</div>
                  </div>
                  <div>
                    <div className="text-xs uppercase text-slate-500">Candidates</div>
                    <div className="font-medium text-slate-950">{selectedCandidateCount ? `${selectedCandidateCount} selected` : "Not selected"}</div>
                    {selectedCandidateCount === 1 && selectedCandidate ? (
                      <div className="text-slate-500">{selectedCandidate.email}</div>
                    ) : (
                      <div className="text-slate-500">Each new hire gets their own packet.</div>
                    )}
                  </div>
                  <div>
                    <div className="text-xs uppercase text-slate-500">Signers</div>
                    <div className="mt-2 space-y-2">
                      {signers.map((signer) => (
                        <div key={signer.key} className="rounded border bg-white px-3 py-2">
                          <div className="font-medium text-slate-900">{signer.name || signer.email}</div>
                          <div className="text-xs text-slate-500">{signer.email} - order {signer.order}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs uppercase text-slate-500">Details to collect</div>
                    <div className="mt-2 rounded border bg-white px-3 py-2">
                      <div className="font-medium text-slate-900">{candidateFormTitle || `Onboarding details`}</div>
                      <div className="text-xs text-slate-500">{candidateFormFields.length} field(s)</div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {candidateFormFields.slice(0, 8).map((field) => (
                          <span key={field.id} className="rounded border bg-slate-50 px-2 py-1 text-xs text-slate-600">
                            {field.label} - {formFieldTypeLabel(field.type)}
                          </span>
                        ))}
                        {candidateFormFields.length > 8 && (
                          <span className="rounded border bg-slate-50 px-2 py-1 text-xs text-slate-600">+{candidateFormFields.length - 8} more</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="text-xs uppercase text-slate-500">Documents</div>
                    <div className="mt-2 space-y-2">
                      {selectedDocuments.map((document, index) => (
                        <div key={document._id} className="rounded border bg-white px-3 py-2">
                          <div className="font-medium text-slate-900">{index + 1}. {document.title}</div>
                          <div className="text-xs text-slate-500">{documentFieldsById[document._id]?.length || 0} fields</div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <Button className="w-full" onClick={submit} disabled={submitting || !selectedCandidateCount || !candidateFormFields.length}>
                    {sendingNow ? <Send className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
                    {submitting ? "Creating..." : sendingNow ? "Create and send" : "Create draft"}
                  </Button>
                </div>
              </aside>
            </div>
          </section>
        )}
      </div>
    </div>
    </>
  );
}
