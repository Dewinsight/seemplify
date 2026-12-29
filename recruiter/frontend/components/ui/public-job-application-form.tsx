"use client"

import { useState, useRef } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { FileText, Upload, X } from '@/components/SeemplifyIcons'
import { apiRequest } from '@/services/apiConfig'
import { SENT_APPLICATION_KEY } from '@/lib/public-jobs'

const applicationFormSchema = z.object({
  firstName: z.string().min(2, {
    message: "Enter your first name.",
  }),
  lastName: z.string().min(2, {
    message: "Enter your last name.",
  }),
  email: z.string().email({
    message: "Enter an email address, such as ada@example.com.",
  }),
  phone: z.string().min(10, {
    message: "Enter a phone number with at least 10 digits.",
  }),
  isOrganizationStaff: z.boolean(),
  coverLetter: z.string().optional(),
})

type ApplicationFormValues = z.infer<typeof applicationFormSchema>

interface PublicJobApplicationFormProps {
  jobId: string
  jobTitle: string
  companyName?: string
  companyId?: string
  onClose: () => void
}

type SubmissionStage = 'idle' | 'creating' | 'securing'

type CommittedApplication = {
  candidateId: string
  successUrl: string
}

type PublicApplicationCapability = {
  token: string
  expiresAt?: string
}

type PersistedApplicationAttempt = {
  idempotencyKey: string
  fingerprint: string
}

const PUBLIC_APPLICATION_ATTEMPT_PREFIX = 'seemplify_public_application_attempt_v1:'

async function applicationFingerprint(data: ApplicationFormValues) {
  const canonical = JSON.stringify({
    firstName: data.firstName.trim(),
    lastName: data.lastName.trim(),
    email: data.email.trim().toLowerCase(),
    phone: data.phone.trim(),
    coverLetter: data.coverLetter || '',
    isOrganizationStaff: Boolean(data.isOrganizationStaff),
  })
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  // This value only reconciles a browser retry; the server independently
  // verifies its own SHA-256 request fingerprint.
  let hash = 2166136261
  for (let index = 0; index < canonical.length; index += 1) {
    hash ^= canonical.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `fallback-${(hash >>> 0).toString(16)}`
}

export function PublicJobApplicationForm({
  jobId, 
  jobTitle, 
  companyName,
  companyId,
  onClose, 
}: PublicJobApplicationFormProps) {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submissionStage, setSubmissionStage] = useState<SubmissionStage>('idle')
  const [committedApplication, setCommittedApplication] = useState<CommittedApplication | null>(null)
  const [uploadedFile, setUploadedFile] = useState<File | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fileButtonRef = useRef<HTMLButtonElement>(null)
  const applicationAttemptRef = useRef<PersistedApplicationAttempt | null>(null)
  const submittedDataRef = useRef<ApplicationFormValues | null>(null)
  // The raw bearer capability deliberately stays in memory. A reload replays
  // candidate creation with the original idempotency key to rotate it.
  const applicationCapabilityRef = useRef<PublicApplicationCapability | null>(null)

  const attemptStorageKey = `${PUBLIC_APPLICATION_ATTEMPT_PREFIX}${jobId}`

  const getApplicationAttempt = async (data: ApplicationFormValues) => {
    const fingerprint = await applicationFingerprint(data)
    let current = applicationAttemptRef.current

    if (!current && typeof window !== 'undefined') {
      try {
        const stored = sessionStorage.getItem(attemptStorageKey)
        if (stored) current = JSON.parse(stored) as PersistedApplicationAttempt
      } catch {
        // Storage can be unavailable in privacy-restricted browser contexts.
      }
    }

    if (!current || current.fingerprint !== fingerprint) {
      current = {
        idempotencyKey: globalThis.crypto?.randomUUID?.()
          || `${jobId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fingerprint,
      }
    }

    applicationAttemptRef.current = current
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(attemptStorageKey, JSON.stringify(current))
      } catch {
        // The in-memory attempt still protects retries in this render.
      }
    }
    return current
  }

  const clearApplicationAttempt = () => {
    applicationAttemptRef.current = null
    applicationCapabilityRef.current = null
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem(attemptStorageKey)
      } catch {
        // Nothing sensitive is left in memory after durable acceptance.
      }
    }
  }

  const form = useForm<ApplicationFormValues>({
    resolver: zodResolver(applicationFormSchema),
    defaultValues: {
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      isOrganizationStaff: false,
      coverLetter: '',
    },
  })

  // CV upload no longer blocks the form: we just stage the file locally.
  // It's sent to the backend (and parsed/analyzed) in the background once
  // the application is submitted, so applicants never wait on extraction.
  const handleFileUpload = (file: File) => {
    if (!file) return

    setUploadError(null)

    const allowedTypes = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
    const allowedExtensions = ['.pdf', '.doc', '.docx']
    const lowerName = file.name.toLowerCase()
    const hasAllowedExtension = allowedExtensions.some((extension) => lowerName.endsWith(extension))
    const hasGenericType = !file.type || file.type === 'application/octet-stream'
    if (!allowedTypes.includes(file.type) && !(hasGenericType && hasAllowedExtension)) {
      setUploadError('Choose a PDF or Word document.')
      return
    }

    if (file.size > 10 * 1024 * 1024) {
      setUploadError('This file is larger than 10 MB. Choose a smaller one.')
      return
    }

    setUploadedFile(file)
  }

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) {
      handleFileUpload(file)
    }
  }

  // Wait only until the server has durably retained the file and returned a
  // tracked 202 response. Analysis remains asynchronous and can safely
  // continue after navigation.
  const secureCvForBackgroundProcessing = async (
    candidateId: string,
    file: File,
    idempotencyKey: string,
    capabilityToken: string,
  ) => {
    const formData = new FormData()
    formData.append('resume', file)
    formData.append('jobId', jobId)
    formData.append('candidateId', candidateId)

    const response = await apiRequest(`/api/candidates/public/upload-cv`, {
      skipAuth: true,
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
        'X-Public-Application-Token': capabilityToken,
        'X-Public-Job-Id': jobId,
        'X-Public-Candidate-Id': candidateId,
      },
      body: formData,
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || response.status !== 202 || !payload.jobId) {
      throw new Error(payload.msg || payload.message || payload.error || 'Try sending it again.')
    }
    return payload
  }

  const handleSubmit = async (data: ApplicationFormValues) => {
    if (!uploadedFile) {
      setUploadError('Add your CV before you send the application.')
      fileButtonRef.current?.focus()
      return
    }

    setSubmissionError(null)
    setIsSubmitting(true)
    let applicationWasCommitted = Boolean(committedApplication)

    try {
      const submissionData = committedApplication && submittedDataRef.current
        ? submittedDataRef.current
        : data
      submittedDataRef.current = submissionData
      const applicationAttempt = await getApplicationAttempt(submissionData)
      const applicationIdempotencyKey = applicationAttempt.idempotencyKey

      // This is also the recovery handshake after a reload or an uncertain CV
      // response: the original key converges on the same candidate and rotates
      // a fresh, short-lived capability without storing that capability.
      setSubmissionStage('creating')
      const createResponse = await apiRequest(`/api/candidates/public`, {
        skipAuth: true,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': applicationIdempotencyKey,
        },
        body: JSON.stringify({
          firstName: submissionData.firstName,
          lastName: submissionData.lastName,
          email: submissionData.email,
          phone: submissionData.phone,
          jobId,
          isOrganizationStaff: submissionData.isOrganizationStaff,
          coverLetter: submissionData.coverLetter || '',
        }),
      })

      if (!createResponse.ok) {
        const errorData = await createResponse.json().catch(() => ({}))
        throw new Error(errorData.msg || errorData.error || 'Failed to submit application')
      }

      const createPayload = await createResponse.json().catch(() => ({}))
      if (createPayload.duplicate && createPayload.accessGranted === false) {
        throw new Error('If you have already applied for this job with this email address, the employer has your application. You do not need to apply again.')
      }
      const candidateId = createPayload.candidate?._id
      const capability = createPayload.applicationCapability as PublicApplicationCapability | undefined
      if (!candidateId || !capability?.token) {
        throw new Error('We could not continue this application. Try again from the browser tab you started in.')
      }
      applicationCapabilityRef.current = capability

      // Redirect to success page with query parameters
      const successUrl = new URL('/public/jobs/application-success', window.location.origin)
      successUrl.searchParams.set('jobTitle', jobTitle)

      const committed = committedApplication || { candidateId, successUrl: successUrl.toString() }
      applicationWasCommitted = true
      setCommittedApplication(committed)
      setSubmissionStage('securing')
      await secureCvForBackgroundProcessing(candidateId, uploadedFile, applicationIdempotencyKey, capability.token)
      clearApplicationAttempt()

      try {
        sessionStorage.setItem(SENT_APPLICATION_KEY, JSON.stringify({ email: submissionData.email, companyName, companyId }))
      } catch {
        // The confirmation page only loses these details.
      }
      window.location.href = committed.successUrl
    } catch (error: any) {
      console.error('Error submitting application:', error)
      setSubmissionError(applicationWasCommitted
        ? `We have your details, but your CV did not arrive. ${error instanceof TypeError ? 'Check your connection, then send it again.' : error.message || 'Try sending it again.'}`
        : error instanceof TypeError
          ? 'We could not send your application. Check your connection, then try again.'
          : error.message || 'We could not send your application. Try again.')
    } finally {
      setIsSubmitting(false)
      setSubmissionStage('idle')
    }
  }

  const removeFile = () => {
    setUploadedFile(null)
    setUploadError(null) // Clear error when removing file
    setSubmissionError(null) // Clear submission error when removing file
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !isSubmitting) onClose() }}>
      <DialogContent
        className="max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto"
        showCloseButton={!isSubmitting}
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Apply for {jobTitle}</DialogTitle>
          <DialogDescription>
            {companyName ? `Your details and CV go to ${companyName}.` : 'Your details and CV go to the employer.'}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} noValidate className="mt-5 space-y-5">
            <div>
              <p id="cv-label" className="mb-2 text-sm font-medium">CV</p>
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-suite-line-strong p-3"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  const file = event.dataTransfer.files?.[0]
                  if (file && !isSubmitting) handleFileUpload(file)
                }}
              >
                {uploadedFile ? (
                  <>
                    <p className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                      <FileText className="h-4 w-4 shrink-0 text-suite-muted" />
                      <span className="truncate font-medium">{uploadedFile.name}</span>
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={removeFile}
                      disabled={isSubmitting}
                      aria-label={`Remove ${uploadedFile.name}`}
                    >
                      <X />
                    </Button>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-suite-muted">Drop your CV here, or choose a file.</p>
                    <Button
                      ref={fileButtonRef}
                      type="button"
                      variant="outline"
                      onClick={() => fileInputRef.current?.click()}
                      aria-describedby="cv-help"
                    >
                      <Upload />
                      Choose file
                    </Button>
                  </>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  aria-labelledby="cv-label"
                  accept=".pdf,.doc,.docx"
                  onChange={handleFileInputChange}
                  className="hidden"
                />
              </div>
              {uploadError ? (
                <p id="cv-help" role="alert" className="mt-2 text-sm text-suite-danger">{uploadError}</p>
              ) : (
                <p id="cv-help" className="mt-2 text-xs text-suite-muted">PDF or Word, up to 10 MB. A photo or scan of a CV may not be readable.</p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="firstName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>First name</FormLabel>
                    <FormControl><Input autoComplete="given-name" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="lastName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Last name</FormLabel>
                    <FormControl><Input autoComplete="family-name" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl><Input type="email" autoComplete="email" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="phone"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Phone</FormLabel>
                    <FormControl><Input type="tel" autoComplete="tel" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="coverLetter"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Cover letter (optional)</FormLabel>
                  <FormControl><Textarea className="min-h-[100px]" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="isOrganizationStaff"
              render={({ field }) => (
                <FormItem className="flex min-h-10 flex-row items-center gap-2.5 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={(checked) => field.onChange(Boolean(checked))} />
                  </FormControl>
                  <FormLabel className="cursor-pointer py-2 font-normal">I already work {companyName ? `at ${companyName}` : 'for this employer'}</FormLabel>
                </FormItem>
              )}
            />

            {submissionError && (
              <p role="alert" className="rounded-lg border border-suite-danger bg-suite-danger-soft px-4 py-3 text-sm text-suite-danger">
                {submissionError}
              </p>
            )}

            <div className="flex flex-col-reverse gap-2 border-t border-suite-line pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>Cancel</Button>
              <Button type="submit" busy={isSubmitting}>
                {isSubmitting
                  ? submissionStage === 'securing' ? 'Sending your CV' : 'Sending your details'
                  : committedApplication ? 'Send CV again' : 'Send application'}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
