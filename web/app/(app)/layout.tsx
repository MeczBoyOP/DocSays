import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";

/** The signed-in pages share one frame, which stays mounted while moving between them. */
export default function SignedInLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
