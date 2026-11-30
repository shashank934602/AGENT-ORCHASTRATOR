import Link from 'next/link';
export default function NotFound() {
  return (
    <div className="px-8 py-16">
      <p className="text-[15px]">This page doesn’t exist.</p>
      <Link href="/" className="mt-2 inline-block text-[13px] text-accent hover:underline">Go to Overview</Link>
    </div>
  );
}
