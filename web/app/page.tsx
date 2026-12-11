import { AppShell } from "@/components/AppShell";
import { ChatWorkspace } from "@/components/chat/ChatWorkspace";

export default function AskPage() {
  return (
    <AppShell active="chat" wide>
      <ChatWorkspace />
    </AppShell>
  );
}
