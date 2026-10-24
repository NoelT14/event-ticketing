import { requiredEnv } from './env.ts';

function api(path: string): string {
  return `http://127.0.0.1:${requiredEnv('MAILPIT_UI_PORT')}/api/v1${path}`;
}

// The plain-text body of the newest email to this address, once it has arrived.
export async function emailTextTo(address: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const search = api(`/search?query=${encodeURIComponent(`to:"${address}"`)}`);

  while (Date.now() < deadline) {
    const found = (await (await fetch(search)).json()) as { messages: { ID: string }[] };
    const [newest] = found.messages;

    if (newest !== undefined) {
      const message = (await (await fetch(api(`/message/${newest.ID}`))).json()) as { Text: string };

      return message.Text;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error(`No email to ${address} within ${String(timeoutMs)} ms`);
}

export function resetLinkIn(text: string): string {
  const link = /(https?:\/\/\S+#token=[A-Za-z0-9_-]{43})/.exec(text)?.[1];

  if (link === undefined) {
    throw new Error(`No reset link in: ${text}`);
  }

  return link;
}
