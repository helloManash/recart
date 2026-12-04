// Sends one email through Gmail's SMTP server (smtp.gmail.com:465, TLS) with a Gmail app password.
// No dependencies: a minimal SMTP client over node:tls. Credentials come from env vars, never code:
//   GMAIL_USER          the Gmail address that sends (e.g. recart.demo@gmail.com)
//   GMAIL_APP_PASSWORD  a 16-character app password for that account (Google Account -> Security -> App passwords)
import { connect } from "node:tls";

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
// Base64 body split into 76-character lines, as MIME requires.
const b64Lines = (s) => b64(s).replace(/.{1,76}/g, "$&\r\n");
// Header values must not carry line breaks (header injection).
const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

export function buildMessage({ from, to, subject, text, html }) {
  const boundary = `recart-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return [
    `From: ReCart <${oneLine(from)}>`,
    `To: <${oneLine(to)}>`,
    `Subject: =?UTF-8?B?${b64(oneLine(subject))}?=`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

// Opens a TLS connection and runs the SMTP conversation. Resolves with the server's final reply, or rejects with
// the first error reply (e.g. "535 Username and Password not accepted").
export function sendGmail({ to, subject, text, html }, { host = "smtp.gmail.com", port = 465, timeoutMs = 15000, connectFn = connect } = {}) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return Promise.reject(new Error("GMAIL_USER / GMAIL_APP_PASSWORD not set"));
  const message = buildMessage({ from: user, to, subject, text, html });

  return new Promise((resolve, reject) => {
    const socket = connectFn({ host, port, servername: host });
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => fail(new Error("SMTP timeout")));
    let buffer = "";
    let waiting = null;
    const fail = (e) => { socket.destroy(); reject(e); };
    socket.on("error", fail);
    socket.on("data", (chunk) => {
      buffer += chunk;
      // A reply is complete at a line "NNN text" (a dash after the code means more lines follow).
      const lines = buffer.split("\r\n");
      const done = lines.findIndex((l) => /^\d{3} /.test(l));
      if (done === -1 || !waiting) return;
      const reply = lines.slice(0, done + 1).join("\n");
      buffer = lines.slice(done + 1).join("\r\n");
      const w = waiting; waiting = null; w(reply);
    });
    const read = () => new Promise((r) => { waiting = r; socket.emit("data", ""); });
    const step = async (command, expect) => {
      if (command !== null) socket.write(command + "\r\n");
      const reply = await read();
      if (!reply.startsWith(String(expect))) throw new Error(`SMTP: ${reply.split("\n").pop().slice(0, 200)}`);
      return reply;
    };

    (async () => {
      await step(null, 220);
      await step("EHLO recart", 250);
      await step(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, 235);
      await step(`MAIL FROM:<${oneLine(user)}>`, 250);
      await step(`RCPT TO:<${oneLine(to)}>`, 250);
      await step("DATA", 354);
      // Base64 bodies never start a line with ".", so no dot-stuffing is needed.
      const final = await step(message + "\r\n.", 250);
      socket.end("QUIT\r\n");
      resolve(final.split("\n").pop());
    })().catch(fail);
  });
}
