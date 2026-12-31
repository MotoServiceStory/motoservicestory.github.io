// deadline-reminders — przypomnienia mailem PT/OC/AC dla Premium.
// POST (tylko harmonogram, nagłówek x-cron-secret) {} ->
//   200 {ok:true, claimed, sent, failed} albo {ok:true, skipped:"..."}
//
// Harmonogram pg_cron woła funkcję codziennie o 07:00 i 08:00 UTC;
// wysyłka następuje tylko, gdy w Europe/Warsaw jest 09:xx, więc mail
// wychodzi ok. 9:00 czasu polskiego przez cały rok (CET i CEST).
// Przypomnienia: 2 miesiące, 1 miesiąc i tydzień przed terminem PT,
// OC albo AC. Tylko Premium, tylko wpisane daty, e-mail konta,
// ustawienie w koncie domyślnie włączone (wyłączenie zatrzymuje
// kolejne wysyłki). Idempotencję i atomowy claim daje baza
// (migracja 0015); jeden przebieg wysyła maks. 50 maili, żeby nie
// zbliżać się do limitu Brevo 100 maili/godz.
//
// Wysyłka: istniejące Brevo Free SMTP (te same dane co logowanie),
// sekrety BREVO_SMTP_* wyłącznie w env funkcji. Zero kosztów.
// verify_jwt=false, autoryzacja wyłącznie sekretem harmonogramu.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  createServiceClient,
  errorResponse,
  jsonResponse,
  parseJsonBody,
  requirePost,
} from "../_shared/helpers.ts";

const APP_URL = "https://motoservicestory.github.io/";
const MAX_PER_RUN = 50;

interface Reminder {
  reminder_id: string;
  user_id: string;
  vehicle_id: string;
  vehicle_name: string;
  vehicle_model: string | null;
  reminder_type: "pt" | "oc" | "ac";
  lead_key: "2m" | "1m" | "7d";
  deadline_date: string;
  email: string;
}

function warsawNow(): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
  };
}

function timingSafeEqualText(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aa = enc.encode(a);
  const bb = enc.encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

function formatDatePl(iso: string): string {
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

function reminderText(r: Reminder): { subject: string; body: string } {
  const what = r.reminder_type === "pt"
    ? "przegląd techniczny (PT)"
    : r.reminder_type === "oc"
    ? "ubezpieczenie OC"
    : "ubezpieczenie AC";
  const when = r.lead_key === "2m"
    ? "za 2 miesiące"
    : r.lead_key === "1m"
    ? "za miesiąc"
    : "za tydzień";
  const vehicle = [r.vehicle_name, r.vehicle_model]
    .filter((x) => x && String(x).trim())
    .join(" · ");
  const date = formatDatePl(r.deadline_date);
  return {
    subject: `Moto Service Story: ${what} kończy się ${date}`,
    body: [
      "Cześć,",
      "",
      `przypominamy: ${what} pojazdu ${vehicle} kończy się ${when}, ${date}.`,
      "",
      `Szczegóły i terminy znajdziesz w aplikacji: ${APP_URL}`,
      "",
      "Przypomnienia możesz wyłączyć w aplikacji: Konto → Przypomnienia mailem PT/OC/AC.",
      "",
      "Moto Service Story — od motocyklisty dla społeczności.",
    ].join("\n"),
  };
}

/* ---- SMTP Brevo: port 465 (TLS). Edge Functions blokują 25/587. ---- */

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function encodeHeader(text: string): string {
  return `=?UTF-8?B?${base64Utf8(text)}?=`;
}

class Smtp {
  private conn: Deno.Conn;
  private buf = "";
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();

  constructor(conn: Deno.Conn) {
    this.conn = conn;
  }

  async readReply(): Promise<{ code: number; text: string }> {
    for (;;) {
      const lines = this.buf.split("\r\n");
      // Kompletna odpowiedź: ostatnia linia "NNN ..." (spacja po kodzie),
      // linie kontynuacji mają "NNN-...".
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const text = lines.slice(0, i + 1).join("\n");
          this.buf = lines.slice(i + 1).join("\r\n");
          return { code: Number(lines[i].slice(0, 3)), text };
        }
      }
      const chunk = new Uint8Array(4096);
      const n = await this.conn.read(chunk);
      if (n === null) throw new Error("SMTP: połączenie zamknięte");
      this.buf += this.decoder.decode(chunk.subarray(0, n), { stream: true });
    }
  }

  async command(cmd: string, expect: number[]): Promise<string> {
    await this.conn.write(this.encoder.encode(cmd + "\r\n"));
    const reply = await this.readReply();
    if (!expect.includes(reply.code)) {
      throw new Error(`SMTP ${reply.code}: ${reply.text.slice(0, 200)}`);
    }
    return reply.text;
  }

  upgradeTls(hostname: string): Promise<Deno.TlsConn> {
    return Deno.startTls(this.conn as Deno.TcpConn, { hostname });
  }

  setConn(conn: Deno.Conn) {
    this.conn = conn;
    this.buf = "";
  }

  close() {
    try {
      this.conn.close();
    } catch { /* już zamknięte */ }
  }
}

async function sendMail(to: string, subject: string, body: string) {
  const host = Deno.env.get("BREVO_SMTP_HOST") ?? "smtp-relay.brevo.com";
  // Supabase Edge Functions blokują wychodzące porty 25 i 587, więc
  // do Brevo łączymy się na 465 (implicit TLS), nawet jeśli Auth SMTP
  // ma ustawione 587 STARTTLS.
  const configuredPort = Number(Deno.env.get("BREVO_SMTP_PORT") ?? "465");
  const port = configuredPort === 587 ? 465 : configuredPort;
  const user = Deno.env.get("BREVO_SMTP_USER");
  const pass = Deno.env.get("BREVO_SMTP_PASS");
  const from = Deno.env.get("BREVO_SMTP_FROM") ?? "motoservicestory@gmail.com";
  const fromName = Deno.env.get("BREVO_SMTP_FROM_NAME") ?? "Moto Service Story";
  if (!user || !pass) {
    throw new Error("Brak konfiguracji Brevo SMTP w sekretach funkcji");
  }

  const smtp = new Smtp(
    port === 465
      ? await Deno.connectTls({ hostname: host, port })
      : await Deno.connect({ hostname: host, port }),
  );
  try {
    const greeting = await smtp.readReply();
    if (greeting.code !== 220) {
      throw new Error(`SMTP ${greeting.code}: ${greeting.text.slice(0, 200)}`);
    }
    await smtp.command("EHLO motoservicestory.github.io", [250]);
    if (port === 587) {
      await smtp.command("STARTTLS", [220]);
      smtp.setConn(await smtp.upgradeTls(host));
      await smtp.command("EHLO motoservicestory.github.io", [250]);
    }
    await smtp.command("AUTH LOGIN", [334]);
    await smtp.command(base64Utf8(user), [334]);
    await smtp.command(base64Utf8(pass), [235]);
    await smtp.command(`MAIL FROM:<${from}>`, [250]);
    await smtp.command(`RCPT TO:<${to}>`, [250, 251]);
    await smtp.command("DATA", [354]);
    const message = [
      `From: ${encodeHeader(fromName)} <${from}>`,
      `To: <${to}>`,
      `Subject: ${encodeHeader(subject)}`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      base64Utf8(body).replace(/(.{76})/g, "$1\r\n"),
      ".",
    ].join("\r\n");
    await smtp.command(message, [250]);
    await smtp.command("QUIT", [221]).catch(() => "");
  } finally {
    smtp.close();
  }
}

/* ---------------- przebieg harmonogramu ---------------- */

serve(async (req) => {
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const secret = Deno.env.get("DEADLINE_REMINDER_CRON_SECRET");
    const given = req.headers.get("x-cron-secret") ?? "";
    if (!secret || !timingSafeEqualText(given, secret)) {
      return errorResponse("Brak autoryzacji.", 401);
    }

    const body = (await parseJsonBody(req)) ?? {};
    if (body.smtp_test === true) {
      // Test operacyjny wyłącznie na skrzynkę aplikacji (nadawcę),
      // nigdy do użytkowników. Wymaga tego samego sekretu harmonogramu.
      const from = Deno.env.get("BREVO_SMTP_FROM") ?? "motoservicestory@gmail.com";
      await sendMail(
        from,
        "Moto Service Story: test przypomnień PT/OC/AC",
        "Test wysyłki przypomnień PT/OC/AC. To wiadomość operacyjna na skrzynkę aplikacji.",
      );
      return jsonResponse({ ok: true, smtp_test: true });
    }
    const force = body.force === true;
    const now = warsawNow();
    if (!force && now.hour !== 9) {
      return jsonResponse({ ok: true, skipped: "poza godziną wysyłki (9:00 Europe/Warsaw)" });
    }

    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc("claim_due_deadline_reminders", {
      p_today: now.date,
      p_limit: MAX_PER_RUN,
    });
    if (error) {
      console.error("deadline-reminders claim error:", error.message);
      return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
    }

    const reminders = (data ?? []) as Reminder[];
    let sent = 0;
    let failed = 0;
    for (const reminder of reminders) {
      const { subject, body: text } = reminderText(reminder);
      try {
        await sendMail(reminder.email, subject, text);
        const { error: doneError } = await supabase.rpc(
          "complete_deadline_reminder",
          { p_reminder_id: reminder.reminder_id, p_sent: true, p_error: null },
        );
        if (doneError) throw new Error(doneError.message);
        sent++;
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message : String(err);
        console.error("deadline-reminders send error:", message);
        await supabase.rpc("complete_deadline_reminder", {
          p_reminder_id: reminder.reminder_id,
          p_sent: false,
          p_error: message,
        });
      }
    }

    return jsonResponse({ ok: true, claimed: reminders.length, sent, failed });
  } catch (err) {
    console.error("deadline-reminders error:", err);
    return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
  }
});
