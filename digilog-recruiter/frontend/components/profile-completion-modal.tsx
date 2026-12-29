'use client';

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useUser } from '@/context/UserContext';

interface ProfileCompletionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const fieldLabels: Record<string, string> = {
  'profile.firstName': 'First name',
  'profile.lastName': 'Last name',
  'profile.title': 'Job title',
  'profile.bio': 'Short bio',
  'profile.phone': 'Phone number',
  'profile.avatar': 'Profile picture',
};

/** "companySize" or "profile.jobTitle" becomes "Company size" or "Job title". */
function fieldLabel(field: string) {
  if (fieldLabels[field]) return fieldLabels[field];
  const words = field.split('.').pop()!.replace(/([A-Z])/g, ' $1').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function ProfileCompletionModal({ open, onOpenChange }: ProfileCompletionModalProps) {
  const { state } = useUser();
  const { user } = state;

  if (!user) return null;

  const missingFields = user.profileCompletion?.missingFields || [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid max-h-[90vh] w-[calc(100vw-2rem)] max-w-md overflow-y-auto border-suite-line bg-suite-surface text-suite-ink">
        <DialogHeader className="text-left">
          <DialogTitle className="text-lg font-semibold">Finish your profile</DialogTitle>
          <DialogDescription className="text-sm text-suite-muted">
            {missingFields.length ? 'These details are still missing:' : 'Check that your details are up to date.'}
          </DialogDescription>
        </DialogHeader>

        {missingFields.length > 0 && (
          <ul className="divide-y divide-suite-line border-y border-suite-line text-sm">
            {missingFields.map((field) => <li key={field} className="py-2.5">{fieldLabel(field)}</li>)}
          </ul>
        )}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Not now</Button>
          <Button asChild>
            <Link href="/settings" onClick={() => onOpenChange(false)}>Add my details</Link>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
