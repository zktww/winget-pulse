import { useState } from 'react';

const GRADIENTS = [
  'linear-gradient(135deg, #155CE8, #318EFD)',
  'linear-gradient(135deg, #7C3AED, #A78BFA)',
  'linear-gradient(135deg, #0E9F6E, #34D399)',
  'linear-gradient(135deg, #D97706, #FBBF24)',
  'linear-gradient(135deg, #E11D48, #FB7185)',
  'linear-gradient(135deg, #0284C7, #38BDF8)',
  'linear-gradient(135deg, #4F46E5, #818CF8)'
];

function hashIndex(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return h % GRADIENTS.length;
}

function extractDomain(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.hostname === 'github.com') return null;
    return u.hostname;
  } catch {
    return null;
  }
}

export function AppAvatar({
  id,
  name,
  homepage,
  size = 'md'
}: {
  id: string;
  name: string;
  homepage?: string | null;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const domain = extractDomain(homepage);
  const bg = GRADIENTS[hashIndex(id)];
  const initial = (name.trim().charAt(0) || id.charAt(0) || 'W').toUpperCase();

  const sizeCls =
    size === 'lg'
      ? 'w-16 h-16 rounded-2xl text-[24px]'
      : size === 'sm'
        ? 'w-9 h-9 rounded-xl text-[14px]'
        : 'w-11 h-11 rounded-xl text-[17px]';

  if (domain && !imgFailed) {
    return (
      <div
        className={`${sizeCls} shrink-0 grid place-items-center overflow-hidden bg-[var(--s2)] p-2`}
      >
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`}
          alt=""
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain rounded-md"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeCls} shrink-0 grid place-items-center text-white font-bold select-none shadow-xs`}
      style={{ background: bg }}
      aria-hidden="true"
    >
      {initial}
    </div>
  );
}
