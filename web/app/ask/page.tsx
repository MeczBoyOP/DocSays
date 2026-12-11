import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { ChatWorkspace } from "@/components/chat/ChatWorkspace";

export const metadata: Metadata = { title: "Ask" };

export default function AskPage() {
  return (
    <AppShell active="chat" wide>
      <ChatWorkspace />
    </AppShell>
  );
}
