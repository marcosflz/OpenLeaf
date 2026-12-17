/** Logotipo propio: página y hoja. */
export const Logo = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect x="3" y="2" width="22" height="28" rx="3" fill="#2f9e6a" />
    <rect x="7" y="8" width="11" height="2" rx="1" fill="#fff" />
    <rect x="7" y="12.5" width="7" height="2" rx="1" fill="#fff" />
    <path
      d="M12 27c0-9 6-13 17-13 0 11-6 15-13 14 2-5 5-7 9-9-6 1-10 4-13 8z"
      fill="#0d5c3a"
      stroke="#fff"
      strokeWidth=".8"
    />
  </svg>
);
