import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { Settings } from "@/components/Settings";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <AppShell active="settings">
      <Settings />
    </AppShell>
  );
}
