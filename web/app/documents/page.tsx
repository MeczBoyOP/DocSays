import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { Documents } from "@/components/Documents";

export const metadata: Metadata = { title: "Documents" };

export default function DocumentsPage() {
  return (
    <AppShell active="documents">
      <Documents />
    </AppShell>
  );
}
