import { useEffect, useState } from 'react';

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

function extractCleanInitial(name: string, id: string): string {
  const fromName = name.trim().match(/[A-Za-z0-9\u4e00-\u9fa5]/)?.[0];
  if (fromName) return fromName.toUpperCase();
  const tailId = id.includes('.') ? id.split('.').slice(1).join('') : id;
  const fromId = tailId.match(/[A-Za-z0-9]/)?.[0];
  return (fromId || 'W').toUpperCase();
}

export function AppAvatar({
  id,
  name,
  unlisted = false,
  size = 'md'
}: {
  id: string;
  name: string;
  homepage?: string | null;
  unlisted?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    unlisted || !id.includes('.') ? 'error' : 'loading'
  );

  useEffect(() => {
    setStatus(unlisted || !id.includes('.') ? 'error' : 'loading');
  }, [id, unlisted]);

  const bg = GRADIENTS[hashIndex(id)];
  const initial = extractCleanInitial(name, id);

  const boxCls =
    size === 'lg'
      ? 'w-16 h-16 rounded-2xl text-[24px]'
      : size === 'sm'
        ? 'w-9 h-9 rounded-xl text-[14px]'
        : size === 'xs'
          ? 'w-6 h-6 rounded-lg text-[11px]'
          : 'w-11 h-11 rounded-xl text-[16px]';

  const padCls =
    size === 'lg'
      ? 'p-2.5'
      : size === 'xs'
        ? 'p-1'
        : size === 'sm'
          ? 'p-1.5'
          : 'p-2';

  return (
    <div className={`${boxCls} relative shrink-0 select-none overflow-hidden`}>
      {/* Base fallback monogram (visible while loading or when unlisted/404) */}
      {status !== 'loaded' ? (
        <div
          className="absolute inset-0 grid place-items-center text-white font-bold shadow-xs"
          style={{ background: bg }}
          aria-hidden="true"
        >
          {initial}
        </div>
      ) : null}

      {/* Real Official App Icon proxied & edge-cached via /icon/:id */}
      {status !== 'error' ? (
        <div
          className={`absolute inset-0 grid place-items-center bg-white ring-1 ring-black/6 transition-opacity duration-150 ${padCls} ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <img
            src={`/icon/${encodeURIComponent(id)}`}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth <= 1 && img.naturalHeight <= 1) {
                setStatus('error');
              } else {
                setStatus('loaded');
              }
            }}
            onError={() => setStatus('error')}
            className="w-full h-full object-contain rounded-[4px]"
          />
        </div>
      ) : null}
    </div>
  );
}
