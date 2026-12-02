// Official WinGet Pulse Brand System extracted from design sheet (#21)
// Colors: Royal Blue (#155CE8), Sky Launch Fin (#318EFD), Deep Ink (#051026)

const UPPER_BODY_PATH =
  'M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z';

const LOWER_BODY_PATH =
  'M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z';

const LAUNCH_FIN_PATH =
  'M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z';

export function BrandMark({
  dark = false,
  className = 'w-8 h-8'
}: {
  dark?: boolean;
  className?: string;
}) {
  const bodyColor = dark ? '#FFFFFF' : '#155CE8';
  return (
    <svg
      viewBox="2 8 216 202"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`${className} shrink-0`}
      aria-hidden="true"
    >
      <path d={UPPER_BODY_PATH} fill={bodyColor} />
      <path d={LOWER_BODY_PATH} fill={bodyColor} />
      <path d={LAUNCH_FIN_PATH} fill="#318EFD" />
    </svg>
  );
}

export function BrandAppIcon({
  dark = false,
  className = 'w-9 h-9'
}: {
  dark?: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 256 256"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`${className} shrink-0`}
      aria-hidden="true"
    >
      <rect
        x={4}
        y={4}
        width={248}
        height={248}
        rx={56}
        fill={dark ? '#051026' : '#FFFFFF'}
        stroke={dark ? '#1E293B' : '#E2E8F0'}
        strokeWidth={4}
      />
      <g transform="translate(34, 31) scale(0.86)">
        <path d={UPPER_BODY_PATH} fill={dark ? '#FFFFFF' : '#155CE8'} />
        <path d={LOWER_BODY_PATH} fill={dark ? '#FFFFFF' : '#155CE8'} />
        <path d={LAUNCH_FIN_PATH} fill="#318EFD" />
      </g>
    </svg>
  );
}

export function BrandLockup({
  dark = false,
  size = 'md'
}: {
  dark?: boolean;
  size?: 'sm' | 'md';
}) {
  const markCls = size === 'sm' ? 'w-6 h-6' : 'w-7 h-7 sm:w-8 sm:h-8';
  const textCls =
    size === 'sm'
      ? 'text-sm tracking-tight'
      : 'text-[15px] sm:text-[17px] tracking-[-0.02em]';

  return (
    <span className="inline-flex items-center gap-2 sm:gap-2.5 select-none">
      <BrandMark dark={dark} className={markCls} />
      <span className={`${textCls} leading-none whitespace-nowrap text-[var(--fg)]`}>
        <strong className="font-bold">WinGet</strong>{' '}
        <span className="font-normal">Pulse</span>
      </span>
    </span>
  );
}
