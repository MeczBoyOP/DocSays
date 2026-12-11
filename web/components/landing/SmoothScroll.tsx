"use client";

import Lenis from "lenis";
import "lenis/dist/lenis.css";
import { useEffect } from "react";

/**
 * Smooth, eased wheel scrolling for the landing page (Lenis). Touch keeps the phone's own
 * scrolling, people who ask for reduced motion get plain scrolling, and in-page links glide
 * to their section, stopping at its scroll margin below the sticky header.
 *
 * Only the landing page uses it: the signed-in app scrolls inside its own panes (the chat
 * follows each new answer), where native scrolling is the right feel.
 */
export function SmoothScroll() {
  useEffect(() => {
    const lenis = new Lenis({
      autoRaf: true,
      lerp: 0.1,
      anchors: true,
      allowNestedScroll: true,
      stopInertiaOnNavigate: true,
    });
    return () => lenis.destroy();
  }, []);

  return null;
}
