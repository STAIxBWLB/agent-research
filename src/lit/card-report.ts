import { readScope, scopeSubquestions, taggedSubquestions } from "../scope.ts";
import { openStudy } from "../study.ts";
import { citationLabel, corporateAuthor } from "./bibtex.ts";
import { loadCandidates } from "./candidates.ts";
import { readCard } from "./cards.ts";

export const CARD_REPORT_BYTES = 512 * 1024;
const cellText = (value: string) => value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
const markdown = (value: string) => cellText(value).replace(/[\\|`*_[\]<>]/g, "\\$&");
const csv = (value: string) => {
  const safe = cellText(value);
  return `"${(/^[\s]*[=+@-]/.test(safe) || /^[\t\r\n]/.test(value) ? "'" + safe : safe).replace(/"/g, '""')}"`;
};

export function cardReport(dirArg: string, format: "md" | "csv", by?: "sq") {
  const { dir } = openStudy(dirArg);
  const questions = by === "sq" ? scopeSubquestions(readScope(dir)) : [];
  const columns = [...(by === "sq" ? ["Subquestion"] : []), "ID", "Citation", "Title", "Corporate author", "Evidence level", "Summary", "Follow-ups"];
  const lines: string[] = [], unreadableCards: string[] = [];
  let bytes = 0, rows = 0;
  const emit = (line: string) => {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > CARD_REPORT_BYTES) throw new Error("lit card export: report exceeds 512 KiB; narrow the included set or omit --by sq and retry");
    lines.push(line);
  };
  const row = (fields: string[]) => format === "csv" ? fields.map(csv).join(",") : `| ${fields.map(markdown).join(" | ")} |`;
  emit(row(columns));
  if (format === "md") emit(row(columns.map(() => "---")));
  for (const candidate of loadCandidates(dir)) {
    if (candidate.status !== "included") continue;
    let card: ReturnType<typeof readCard>;
    try { card = readCard(dir, candidate.id); }
    catch { unreadableCards.push(candidate.id); continue; }
    if (!card) continue;
    const fields = [candidate.id, citationLabel(candidate), candidate.title, corporateAuthor(candidate) ?? "",
      card.evidenceLevel ?? "", card.summary, card.followUps?.join(" / ") ?? ""];
    const tags = taggedSubquestions(questions, candidate.sq);
    for (const heading of by === "sq" ? tags.length ? tags.map(tag => tag.id) : ["Untagged"] : [""]) {
      emit(row(heading ? [heading, ...fields] : fields));
      rows++;
    }
  }
  return { format, rows, text: lines.join("\n") + "\n", unreadableCards };
}
