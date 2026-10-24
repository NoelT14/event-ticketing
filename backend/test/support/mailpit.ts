import { requiredEnv } from '../../src/config/required-env.js';

export interface MailpitMessage {
  ID: string;
  Subject: string;
}

interface MailpitSearch {
  messages: MailpitMessage[];
}

interface MailpitDetail {
  Text: string;
}

// Mailpit's HTTP API, the one its own web page uses. The port comes from .env, loaded by the app.
function api(path: string): string {
  return `http://127.0.0.1:${requiredEnv('MAILPIT_UI_PORT')}/api/v1${path}`;
}

function searchTo(address: string): string {
  return `/search?query=${encodeURIComponent(`to:"${address}"`)}`;
}

export async function emailsTo(address: string): Promise<MailpitMessage[]> {
  const response = await fetch(api(searchTo(address)));
  const body = (await response.json()) as MailpitSearch;

  return body.messages;
}

export async function textOf(message: MailpitMessage): Promise<string> {
  const response = await fetch(api(`/message/${message.ID}`));
  const body = (await response.json()) as MailpitDetail;

  return body.Text;
}

export async function deleteEmailsTo(address: string): Promise<void> {
  await fetch(api(searchTo(address)), { method: 'DELETE' });
}

export function resetTokenIn(text: string): string {
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(text)?.[1];

  if (token === undefined) {
    throw new Error(`No reset link in: ${text}`);
  }

  return token;
}
