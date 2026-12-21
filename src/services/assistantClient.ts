export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export type AssistantMode = 'fast' | 'strong';

export interface AssistantRequest {
  messages: ChatTurn[];
  pageImage?: string | null;
  pageNumber?: number | null;
  fileName?: string;
  mode?: AssistantMode;
  signal?: AbortSignal;
  /** Called with the full reply so far each time new text arrives. */
  onText: (fullText: string) => void;
}

/** Streams the assistant's reply from the server (the API key never reaches the browser). */
export async function streamAssistantReply(req: AssistantRequest): Promise<string> {
  const res = await fetch('/api/assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: req.signal,
    body: JSON.stringify({
      messages: req.messages,
      pageImage: req.pageImage ?? null,
      pageNumber: req.pageNumber ?? null,
      fileName: req.fileName ?? '',
      mode: req.mode ?? 'fast',
    }),
  });

  if (!res.ok) {
    let message = `Server error (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      // not JSON
    }
    throw new Error(message);
  }

  if (!res.body) {
    const text = await res.text();
    req.onText(text);
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    full += decoder.decode(value, { stream: true });
    req.onText(full);
  }
  full += decoder.decode();
  req.onText(full);
  return full;
}
