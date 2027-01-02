import { idpUrl } from '@/app/site-config'

/** How many naira $1 is today, from Identity. Null when it cannot be read; the page then stays in naira. */
export async function getNairaPerDollar(): Promise<number | null> {
  try {
    const response = await fetch(idpUrl('/api/plans/exchange-rate'), {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(4000),
    })
    if (!response.ok) return null
    const { rate } = (await response.json()) as { rate?: unknown }
    return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null
  } catch {
    return null
  }
}
