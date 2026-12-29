import { BusyMark } from '@/components/BusyMark';

/* OpenPage, in the root layout, moves on from here. */
export default function GoPage() {
  return (
    <main role="status" style={{ minHeight: '60vh', display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 12 }}>
      <BusyMark />
      <p>Opening the page…</p>
    </main>
  );
}
