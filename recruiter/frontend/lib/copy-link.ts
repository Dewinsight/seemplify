import { toast } from '@/components/ui/use-toast'

/** Copies a link on this site and says so. If the browser refuses, the link is shown to copy by hand. */
export async function copyLink(path: string, { title, note }: { title: string; note: string }) {
  const link = new URL(path, window.location.origin).toString()
  try {
    await navigator.clipboard.writeText(link)
    toast({ title, description: note })
  } catch {
    toast({ title: 'Copy this link', description: link })
  }
}
