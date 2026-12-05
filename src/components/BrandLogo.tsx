export function BrandLogo() {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        fill="none"
        className="w-11 h-11 shrink-0"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="ew-ref-ambient" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#38E8FF" stopOpacity="0.32" />
            <stop offset="55%" stopColor="#0EA5E9" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="ew-ref-sweep" cx="62%" cy="34%" r="54%">
            <stop offset="0%" stopColor="#38E8FF" stopOpacity="0.34" />
            <stop offset="65%" stopColor="#0E2E52" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#081426" stopOpacity="0.7" />
          </radialGradient>
          <linearGradient id="ew-ref-ring" x1="32" y1="10" x2="32" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#8CF8FF" />
            <stop offset="35%" stopColor="#2FD8F4" />
            <stop offset="72%" stopColor="#3294F0" />
            <stop offset="100%" stopColor="#5C6CE8" />
          </linearGradient>
          <linearGradient id="ew-ref-orbit" x1="40" y1="58" x2="26" y2="5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#546CE8" stopOpacity="0.78" />
            <stop offset="45%" stopColor="#2BB5EE" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#72F2FF" stopOpacity="1" />
          </linearGradient>
          <linearGradient id="ew-ref-grid" x1="32" y1="11" x2="32" y2="53" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#67E8F9" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#3B82F6" stopOpacity="0.52" />
          </linearGradient>
          <radialGradient id="ew-ref-blip-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FF9F1C" stopOpacity="0.95" />
            <stop offset="45%" stopColor="#F97316" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#F97316" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="ew-ref-blip-core" cx="38%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="55%" stopColor="#FB923C" />
            <stop offset="100%" stopColor="#EA580C" />
          </radialGradient>
        </defs>

        {/* Soft ambient glow around the top-right sweep arrow */}
        <circle cx="46" cy="18" r="15" fill="url(#ew-ref-ambient)" />

        {/* Radar interior fill */}
        <circle cx="32" cy="32" r="21.2" fill="url(#ew-ref-sweep)" />

        {/* Single uniform concentric outer orbit arrow (exact center 32,32; exact radius 27.6) */}
        <path
          d="M58.25 23.47A27.6 27.6 0 1 1 50.82 11.82"
          stroke="url(#ew-ref-orbit)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <polygon points="54.45,15.85 52.05,8.85 48.20,13.25" fill="#47DDF8" />

        {/* Inner concentric rings and crosshairs */}
        <circle cx="32" cy="32" r="14.3" stroke="url(#ew-ref-grid)" strokeWidth="1.45" />
        <circle cx="32" cy="32" r="7.4" stroke="url(#ew-ref-grid)" strokeWidth="1.45" />
        <path d="M32 10.8V53.2M10.8 32H53.2" stroke="url(#ew-ref-grid)" strokeWidth="1.35" />

        {/* Main inner radar ring */}
        <circle cx="32" cy="32" r="21.2" stroke="url(#ew-ref-ring)" strokeWidth="3.5" />

        {/* Radar sweep needle & center hub */}
        <line x1="32" y1="32" x2="42.15" y2="21.85" stroke="#8CEEFF" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="32" cy="32" r="3.1" fill="#2DD4F4" />

        {/* Glowing orange-amber target blip seated on the middle ring */}
        <circle cx="42.15" cy="21.85" r="8.2" fill="url(#ew-ref-blip-glow)" />
        <circle cx="42.15" cy="21.85" r="4.0" fill="url(#ew-ref-blip-core)" />
      </svg>

      <span className="relative flex flex-col leading-[0.9] tracking-[-0.02em] font-extrabold pr-1.5">
        <span className="text-[1rem] sm:text-[1.0625rem] bg-gradient-to-b from-[#45F3FF] via-[#27C2FA] to-[#3B7BF6] bg-clip-text text-transparent">
          eBay
        </span>
        <span className="text-[1rem] sm:text-[1.0625rem] bg-gradient-to-b from-white via-[#F0FAFF] to-[#CBEFFF] bg-clip-text text-transparent">
          Watch
        </span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          className="pointer-events-none absolute -right-0.5 bottom-[0.3125rem] w-3.5 h-3.5"
          aria-hidden="true"
        >
          <defs>
            <radialGradient id="ew-ref-glint" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
              <stop offset="35%" stopColor="#BAE6FD" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="12" cy="12" r="7" fill="url(#ew-ref-glint)" />
          <path
            d="M12 1L12.55 11.45L23 12L12.55 12.55L12 23L11.45 12.55L1 12L11.45 11.45L12 1Z"
            fill="#F0FAFF"
            fillOpacity="0.9"
          />
        </svg>
      </span>
    </span>
  );
}
