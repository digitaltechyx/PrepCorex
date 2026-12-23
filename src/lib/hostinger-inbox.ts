/**
 * Read Hostinger inbox headers for the admin work summary.
 * Uses the same mailbox login as SMTP. Does not mark messages read.
 */

import tls from "tls";

const IMAP_HOST = "imap.hostinger.com";
const IMAP_PORT = 993;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type HostingerEmailHit = {
  name: string;
  subject: string;
  atMs: number;
};

function imapDate(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getUTCDate()).padStart(2, "0")}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

function quoteImap(value: string): string {
  return `"${String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function decodeMimeWord(value: string): string {
  return String(value || "").replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_all, _charset, enc, text) => {
    try {
      if (String(enc).toUpperCase() === "B") return Buffer.from(text, "base64").toString("utf8");
      return text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m: string, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      );
    } catch {
      return text;
    }
  });
}

function parseFrom(raw: string): string {
  const value = decodeMimeWord(String(raw || "").replace(/\s+/g, " ").trim());
  const angled = value.match(/^(.*)<([^>]+)>$/);
  if (angled) {
    const name = angled[1].replace(/^"|"$/g, "").trim();
    return name || angled[2].trim();
  }
  return value || "Unknown sender";
}

function headerValue(block: string, name: string): string {
  const match = block.match(new RegExp(`^${name}:\\s*([\\s\\S]*?)(?=\\r?\\n[^\\s]|$)`, "im"));
  return match ? match[1].replace(/\r?\n[ \t]+/g, " ").trim() : "";
}

function parseInternalDate(raw: string): number {
  const match = String(raw || "").match(/INTERNALDATE "([^"]+)"/i);
  if (!match) return 0;
  const parts = match[1].match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/);
  if (!parts) {
    const fallback = Date.parse(match[1]);
    return Number.isFinite(fallback) ? fallback : 0;
  }
  const month = MONTHS.findIndex((name) => name.toLowerCase() === parts[2].toLowerCase());
  if (month < 0) return 0;
  const offset = parts[7];
  const sign = offset.startsWith("-") ? -1 : 1;
  const offsetMs = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(3, 5))) * 60 * 1000;
  return Date.UTC(Number(parts[3]), month, Number(parts[1]), Number(parts[4]), Number(parts[5]), Number(parts[6])) - offsetMs;
}

function readUntilTagged(socket: tls.TLSSocket, tag: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Hostinger inbox timed out"));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      if (lines.some((line) => line.startsWith(`${tag} `) || (tag === "*" && line.startsWith("* OK")))) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

async function command(socket: tls.TLSSocket, tag: string, text: string): Promise<string> {
  socket.write(`${tag} ${text}\r\n`);
  const response = await readUntilTagged(socket, tag, 20000);
  if (!new RegExp(`^${tag} OK`, "m").test(response)) {
    throw new Error(`Hostinger inbox rejected ${text.split(" ")[0]}`);
  }
  return response;
}

export async function fetchHostingerEmailsInWindow(
  startMs: number,
  endMs: number
): Promise<{ emails: HostingerEmailHit[]; error: string | null }> {
  const user = String(process.env.SMTP_USER || process.env.HOSTINGER_IMAP_USER || "").trim();
  const password = String(process.env.SMTP_PASSWORD || process.env.HOSTINGER_IMAP_PASSWORD || "").trim();
  if (!user || !password) {
    return { emails: [], error: "Hostinger mailbox login is not configured." };
  }

  const socket = tls.connect({ host: IMAP_HOST, port: IMAP_PORT, servername: IMAP_HOST });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", () => resolve());
      socket.once("error", reject);
    });
    await readUntilTagged(socket, "*", 15000).catch(() => "");

    await command(socket, "A1", `LOGIN ${quoteImap(user)} ${quoteImap(password)}`);
    await command(socket, "A2", "SELECT INBOX");
    const search = await command(socket, "A3", `UID SEARCH SINCE ${imapDate(startMs - 24 * 60 * 60 * 1000)}`);
    const searchLine = search.split(/\r?\n/).find((line) => line.startsWith("* SEARCH")) || "";
    const uids = searchLine
      .replace("* SEARCH", "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(-250);
    if (uids.length === 0) {
      await command(socket, "A5", "LOGOUT").catch(() => "");
      return { emails: [], error: null };
    }

    const fetched = await command(
      socket,
      "A4",
      `UID FETCH ${uids.join(",")} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])`
    );
    await command(socket, "A5", "LOGOUT").catch(() => "");

    const emails: HostingerEmailHit[] = [];
    const chunks = fetched.split(/\* \d+ FETCH /).slice(1);
    for (const chunk of chunks) {
      const atMs = parseInternalDate(chunk);
      if (!atMs || atMs < startMs || atMs >= endMs) continue;
      emails.push({
        name: parseFrom(headerValue(chunk, "From")),
        subject: decodeMimeWord(headerValue(chunk, "Subject")) || "(no subject)",
        atMs,
      });
    }
    emails.sort((a, b) => a.atMs - b.atMs);
    return { emails, error: null };
  } catch (err) {
    return { emails: [], error: err instanceof Error ? err.message : "Could not read Hostinger inbox." };
  } finally {
    socket.destroy();
  }
}
