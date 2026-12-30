// generate-vehicle-pdf-v2 — PDF historii pojazdu (kontrakt pkt 6).
// POST {vehicle_id} z JWT właściciela ALBO POST {token} (token QR).
// Tylko wpisy approved+disputed, sporne oznaczone wraz z powodem.
// Błędy zapytań -> 500 z komunikatem JSON po polsku, nigdy cicha pusta
// lista. Polskie znaki transliterowane do ASCII (font standardowy PDF
// Helvetica nie ma ą/ł/ż) — jawnie też w treści PDF i w README.
// verify_jwt=false, bo wariant z tokenem QR jest publiczny; JWT
// właściciela weryfikowany w kodzie (requireUser).

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  PDFDocument,
  rgb,
  StandardFonts,
} from "https://esm.sh/pdf-lib@1.17.1?target=deno";
import {
  authorLabel,
  corsHeaders,
  createServiceClient,
  errorResponse,
  findVehicleByTokenOrCode,
  normalizeVehicleCode,
  handleOptions,
  isUuid,
  parseJsonBody,
  requirePost,
  requireUser,
  userIsPremium,
  PREMIUM_REQUIRED_MESSAGE,
  transliteratePolish,
  type VehicleRow,
} from "../_shared/helpers.ts";

const TYPE_LABELS: Record<string, string> = {
  olej: "Olej i filtry",
  "przygotowanie-sezonu": "Przygotowanie do sezonu",
  naped: "Napęd",
  "naped-lancuch": "Napęd — łańcuch",
  "naped-zebatki": "Napęd — zębatki",
  "naped-komplet": "Napęd — komplet",
  opony: "Opony",
  "opony-przod": "Opony — przód",
  "opony-tyl": "Opony — tył",
  "opony-komplet": "Opony — komplet",
  hamulce: "Hamulce",
  "hamulce-przod-klocki": "Hamulce — przód, klocki",
  "hamulce-przod-tarcze": "Hamulce — przód, tarcze",
  "hamulce-przod-klocki-tarcze": "Hamulce — przód, klocki i tarcze",
  "hamulce-tyl-klocki": "Hamulce — tył, klocki",
  "hamulce-tyl-tarcze": "Hamulce — tył, tarcze",
  "hamulce-tyl-klocki-tarcze": "Hamulce — tył, klocki i tarcze",
  zawieszenie: "Serwis zawieszenia",
  "zawieszenie-przod": "Serwis zawieszenia — przód",
  "zawieszenie-tyl": "Serwis zawieszenia — tył",
  "zawieszenie-przod-tyl": "Serwis zawieszenia — przód i tył",
  silnik: "Silnik",
  zawory: "Zawory",
  "synchro-gaznikow": "Synchro gaźników",
  "sprzeglo-skrzynia": "Sprzęgło i skrzynia",
  elektryka: "Elektryka i akumulator",
  chlodzenie: "Układ chłodzenia",
  wydech: "Układ wydechowy",
  rozrzad: "Rozrząd",
  lozyska: "Łożyska",
  "uklad-kierowniczy": "Układ kierowniczy",
  klimatyzacja: "Klimatyzacja",
  diagnostyka: "Diagnostyka",
  przeglad: "Przegląd techniczny",
  owiewki: "Owiewki",
  mechaniczne: "Naprawy mechaniczne",
  inne: "Inne",
  "hamulce-klocki": "Hamulce — klocki",
  "hamulce-tarcze": "Hamulce — tarcze",
  "hamulce-plyn": "Hamulce — płyn hamulcowy",
  "hamulce-przewody": "Hamulce — przewody",
  "hamulce-zaciski": "Hamulce — zaciski",
  "hamulce-inne": "Hamulce — inne",
  nadwozie: "Nadwozie i lakier",
  tarcze: "Hamulce — tarcze",
  klocki: "Hamulce — klocki",
  plyn: "Hamulce — płyn hamulcowy",
  lagi: "Serwis zawieszenia — olej w lagach",
};

interface ReportRow {
  date: string | null;
  type: string | null;
  title: string | null;
  note: string | null;
  mileage: number | null;
  status: string;
  author_type: string | null;
  workshop_name: string | null;
  disputed_reason: string | null;
  created_at: string | null;
}

serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  try {
    const body = await parseJsonBody(req);
    if (!body) return errorResponse("Nieprawidłowe dane żądania.", 400);

    const supabase = createServiceClient();

    // --- Autoryzacja: token QR albo JWT właściciela -----------------------
    let vehicle: VehicleRow;

    if ((body.token !== undefined && body.token !== null && body.token !== "") ||
        normalizeVehicleCode(body.code)) {
      const result = await findVehicleByTokenOrCode(supabase, body);
      if (!result.ok) return errorResponse(result.error, result.status);
      vehicle = result.vehicle;
    } else {
      if (!isUuid(body.vehicle_id)) {
        return errorResponse(
          "Podaj pojazd albo kod QR pojazdu.",
          400,
        );
      }
      const user = await requireUser(req, supabase);
      if (!user) {
        return errorResponse("Zaloguj się, aby pobrać historię pojazdu.", 401);
      }
      const { data, error } = await supabase
        .from("vehicles")
        .select("id, user_id, name, model, current_mileage")
        .eq("id", (body.vehicle_id as string).trim())
        .maybeSingle();
      if (error) {
        console.error("pdf vehicle error:", error.message);
        return errorResponse("Błąd serwera. Spróbuj ponownie.", 500);
      }
      // Cudzy pojazd wygląda tak samo jak nieistniejący.
      if (!data || data.user_id !== user.id) {
        return errorResponse("Nie znaleziono pojazdu.", 404);
      }
      vehicle = data as VehicleRow;
    }

    // PDF historii to funkcja Premium właściciela pojazdu (także przez QR:
    // kupujący pobiera PDF, gdy sprzedający ma Premium).
    if (!(await userIsPremium(supabase, vehicle.user_id))) {
      return errorResponse(PREMIUM_REQUIRED_MESSAGE, 403);
    }

    // --- Historia: tylko approved+disputed, błędy jawne -------------------
    const { data: history, error: historyError } = await supabase
      .from("service_reports")
      .select(
        "date, type, title, note, mileage, status, author_type, workshop_name, disputed_reason, created_at",
      )
      .eq("vehicle_id", vehicle.id)
      .in("status", ["approved", "disputed"])
      .order("date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false });
    if (historyError) {
      console.error("pdf history error:", historyError.message);
      return errorResponse(
        "Nie udało się pobrać historii pojazdu. Spróbuj ponownie.",
        500,
      );
    }
    const reports = (history ?? []) as ReportRow[];

    // --- Generowanie PDF ---------------------------------------------------
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const pageWidth = 595.28; // A4
    const pageHeight = 841.89;
    const margin = 60;
    const contentWidth = pageWidth - margin * 2;
    const fontSize = 10;
    const lineHeight = 13;
    const bottomLimit = 80;

    // deno-lint-ignore no-explicit-any
    const pages: any[] = [];
    // deno-lint-ignore no-explicit-any
    let page: any;
    let y = 0;

    const t = (text: string) => transliteratePolish(text);

    function wrapText(
      text: string,
      maxWidth: number,
      // deno-lint-ignore no-explicit-any
      useFont: any = font,
      size: number = fontSize,
    ): string[] {
      const lines: string[] = [];
      for (const paragraph of t(text).split("\n")) {
        const words = paragraph.split(/\s+/).filter(Boolean);
        if (words.length === 0) continue;
        let current = "";
        for (const word of words) {
          // Bardzo długie słowo dzielimy na kawałki mieszczące się w kolumnie.
          let rest = word;
          while (useFont.widthOfTextAtSize(rest, size) > maxWidth) {
            let cut = rest.length;
            while (
              cut > 1 &&
              useFont.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth
            ) {
              cut--;
            }
            if (current) {
              lines.push(current);
              current = "";
            }
            lines.push(rest.slice(0, cut));
            rest = rest.slice(cut);
          }
          const test = current ? `${current} ${rest}` : rest;
          if (useFont.widthOfTextAtSize(test, size) > maxWidth) {
            if (current) lines.push(current);
            current = rest;
          } else {
            current = test;
          }
        }
        if (current) lines.push(current);
      }
      return lines.length > 0 ? lines : [""];
    }

    function truncate(
      text: string,
      maxWidth: number,
      // deno-lint-ignore no-explicit-any
      useFont: any = font,
      size: number = fontSize,
    ): string {
      const clean = t(text);
      if (useFont.widthOfTextAtSize(clean, size) <= maxWidth) return clean;
      let cut = clean.length;
      while (
        cut > 1 &&
        useFont.widthOfTextAtSize(`${clean.slice(0, cut)}...`, size) > maxWidth
      ) {
        cut--;
      }
      return `${clean.slice(0, cut)}...`;
    }

    function newPage(withTableHeader: boolean): void {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      pages.push(page);
      y = pageHeight - 80;
      if (withTableHeader) drawTableHeader();
    }

    function ensureSpace(height: number): void {
      if (y - height < bottomLimit) newPage(true);
    }

    const col = { date: margin, type: margin + 85, mileage: margin + 215, author: margin + 305 };

    function drawTableHeader(): void {
      page.drawRectangle({
        x: margin,
        y: y - 6,
        width: contentWidth,
        height: 22,
        color: rgb(0.95, 0.95, 0.95),
      });
      page.drawText("Data uslugi", { x: col.date + 4, y, size: fontSize, font: fontBold });
      page.drawText("Typ", { x: col.type, y, size: fontSize, font: fontBold });
      page.drawText("Przebieg", { x: col.mileage, y, size: fontSize, font: fontBold });
      page.drawText("Autor wpisu", { x: col.author, y, size: fontSize, font: fontBold });
      y -= 26;
    }

    // Nagłówek dokumentu (pierwsza strona).
    newPage(false);
    page.drawText("Moto Service Story", {
      x: margin,
      y,
      size: 22,
      font: fontBold,
    });
    y -= 28;
    page.drawText("Historia serwisowa pojazdu", {
      x: margin,
      y,
      size: 14,
      font: fontBold,
      color: rgb(0.3, 0.3, 0.3),
    });
    y -= 30;

    const vehicleTitle = vehicle.model
      ? `${vehicle.name} (${vehicle.model})`
      : vehicle.name;
    for (const line of wrapText(`Pojazd: ${vehicleTitle}`, contentWidth, font, 11)) {
      page.drawText(line, { x: margin, y, size: 11, font });
      y -= 16;
    }
    page.drawText(
      t(
        `Aktualny przebieg: ${
          vehicle.current_mileage != null
            ? `${vehicle.current_mileage} km`
            : "brak danych"
        }`,
      ),
      { x: margin, y, size: 11, font },
    );
    y -= 16;
    page.drawText(
      "Uwaga: polskie znaki diakrytyczne uproszczono (ograniczenie fontu PDF).",
      { x: margin, y, size: 8, font, color: rgb(0.45, 0.45, 0.45) },
    );
    y -= 28;

    drawTableHeader();

    if (reports.length === 0) {
      page.drawText("Brak zatwierdzonych wpisow w historii pojazdu.", {
        x: margin,
        y,
        size: fontSize,
        font,
      });
      y -= lineHeight;
    }

    for (const report of reports) {
      ensureSpace(lineHeight * 2);

      const typeLabel = report.type
        ? TYPE_LABELS[report.type] ?? report.type
        : "-";
      page.drawText(report.date ?? "brak daty", {
        x: col.date + 4,
        y,
        size: fontSize,
        font,
      });
      page.drawText(truncate(typeLabel, col.mileage - col.type - 8), {
        x: col.type,
        y,
        size: fontSize,
        font,
      });
      page.drawText(
        report.mileage != null ? `${report.mileage} km` : "-",
        { x: col.mileage, y, size: fontSize, font },
      );
      page.drawText(
        truncate(authorLabel(report), pageWidth - margin - col.author),
        { x: col.author, y, size: fontSize, font },
      );
      y -= lineHeight;

      if (report.status === "disputed") {
        const reasonText = report.disputed_reason
          ? `WPIS SPORNY - powod: ${report.disputed_reason}`
          : "WPIS SPORNY";
        for (const line of wrapText(reasonText, contentWidth, fontBold)) {
          ensureSpace(lineHeight);
          page.drawText(line, {
            x: margin,
            y,
            size: fontSize,
            font: fontBold,
            color: rgb(0.75, 0.2, 0.2),
          });
          y -= lineHeight;
        }
      }

      if (report.title) {
        for (const line of wrapText(report.title, contentWidth, fontBold)) {
          ensureSpace(lineHeight);
          page.drawText(line, { x: margin, y, size: fontSize, font: fontBold });
          y -= lineHeight;
        }
      }

      if (report.note) {
        for (const line of wrapText(report.note, contentWidth)) {
          ensureSpace(lineHeight);
          page.drawText(line, { x: margin, y, size: fontSize, font });
          y -= lineHeight;
        }
      }

      ensureSpace(14);
      page.drawLine({
        start: { x: margin, y: y - 2 },
        end: { x: pageWidth - margin, y: y - 2 },
        thickness: 0.4,
        color: rgb(0.9, 0.9, 0.9),
      });
      y -= 16;
    }

    // Stopki po wygenerowaniu wszystkich stron (znamy ich liczbę).
    const generatedDate = new Date().toISOString().slice(0, 10);
    pages.forEach((p, i) => {
      p.drawLine({
        start: { x: margin, y: 60 },
        end: { x: pageWidth - margin, y: 60 },
        thickness: 0.7,
        color: rgb(0.85, 0.85, 0.85),
      });
      p.drawText(`Strona ${i + 1} / ${pages.length}`, {
        x: pageWidth - margin - 90,
        y: 40,
        size: 9,
        font,
        color: rgb(0.5, 0.5, 0.5),
      });
      p.drawText(`Moto Service Story - ${generatedDate}`, {
        x: margin,
        y: 40,
        size: 9,
        font,
        color: rgb(0.5, 0.5, 0.5),
      });
    });

    const bytes = await pdfDoc.save();
    return new Response(bytes, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename=historia-pojazdu.pdf",
      },
    });
  } catch (err) {
    console.error("generate-vehicle-pdf-v2 error:", err);
    return errorResponse(
      "Nie udało się wygenerować PDF. Spróbuj ponownie.",
      500,
    );
  }
});
