import { useId } from "react";

/**
 * The big word at the foot of the landing page, as on the Astrylx site, forming on a loop:
 * the letter outlines draw themselves on in emerald, teal and cyan, the solid word fills in
 * behind them, the outlines fade, the word holds, then fades and the cycle starts over.
 * Timing lives in the `wordmark-*` keyframes in globals.css.
 *
 * SVG text rather than HTML: only an SVG stroke can be drawn on with a dash offset. The type
 * is sized in vw, so it spans the page at every width. The word stands on the footer's
 * bottom edge, which clips the y's tail, so the whole line reads as resting on the page's end.
 */
export function FooterWordmark() {
  const id = useId();
  const stroke = `${id}-stroke`;
  const fill = `${id}-fill`;

  const text = {
    x: "50%",
    // The baseline is the box's bottom edge, which is the footer's: the letters stand on the
    // edge of the page and the y's tail runs off it.
    y: "100%",
    textAnchor: "middle" as const,
    className: "font-display font-bold",
    style: { fontSize: "var(--wordmark)", letterSpacing: 0 },
  };

  return (
    <div aria-hidden="true" className="pointer-events-none mt-4 select-none px-6">
      <svg className="block h-[calc(var(--wordmark)*0.76)] w-full overflow-visible [--wordmark:19vw] sm:[--wordmark:15vw]">
        <defs>
          <linearGradient id={stroke} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#34d399" />
            <stop offset="45%" stopColor="#2dd4bf" />
            <stop offset="100%" stopColor="#22d3ee" />
          </linearGradient>
          <linearGradient id={fill} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100%">
            <stop offset="0%" stopColor="var(--ink)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--ink)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* The solid word. */}
        <text {...text} fill={`url(#${fill})`} className={`${text.className} wordmark-fill`}>
          DocSays
        </text>
        {/* The outline, drawn on over it. */}
        <text
          {...text}
          fill="none"
          stroke={`url(#${stroke})`}
          strokeWidth="1.5"
          strokeLinejoin="round"
          className={`${text.className} wordmark-stroke`}
        >
          DocSays
        </text>
      </svg>
    </div>
  );
}
