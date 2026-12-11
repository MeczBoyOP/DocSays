import type { Metadata } from "next";
import { ChatWorkspace } from "@/components/chat/ChatWorkspace";

export const metadata: Metadata = { title: "Ask" };

export default function AskPage() {
  return <ChatWorkspace />;
}
