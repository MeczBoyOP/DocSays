import type { AnswerEvent, AskInput } from "@docsays/shared";
import { ApiError, errorFromResponse } from "./api";

/**
 * Asks a question in a chat and calls `onEvent` for each server-sent event as it arrives
 * (POST, so EventSource cannot be used: the stream is read from the fetch body).
 * Anything refused before the stream starts (validation, unknown chat) rejects with an
 * ApiError. Resolves when the stream ends.
 */
export async function askQuestion(
  chatId: string,
  input: AskInput,
  onEvent: (event: AnswerEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api/chats/${chatId}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(input),
      signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK", "Could not reach the server. Check your connection and try again.");
  }
  if (!response.ok) throw await errorFromResponse(response);
  if (!response.body) throw new ApiError(0, "NETWORK", "The answer could not be read. Try again.");

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value.replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      // Lines starting with ":" are keep-alive comments: no data, nothing to do.
      if (data) onEvent(JSON.parse(data) as AnswerEvent);
      boundary = buffer.indexOf("\n\n");
    }
  }
}
