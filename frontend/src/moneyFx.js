/* global BigInt */
import { useEffect, useState } from "react";

const currency = /(?<!\p{L})(?:USD|EUR|долар(?:ів|и|а)?(?: США)?|євро|грн|грив(?:ня|ні|ень|ну))(?!\p{L})|[$€₴]/giu;
const number = /\d+(?:[.,]\d+)?/g;

export function parseMoney(text) {
  const tokens = [...text.matchAll(currency)];
  if (!tokens.length) return {};
  const unclear = { hint: "уточни суму в гривнях у полі вище" };
  if (/(?:^|[^\p{L}])(?:коп|копій(?:ка|ки|ок|ку)|цент(?:и|ів|а)?)(?!\p{L})/iu.test(text)) return unclear;
  const values = [];
  let lastEnd = 0;
  let rest = text;
  for (const { 0: unit, index } of tokens) {
    const before = text.slice(0, index);
    const after = text.slice(index + unit.length);
    const suffix = before.match(/(?<![\d.,])(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,]\d{1,2})?\s*$/);
    const prefix = after.match(/^\s*\d+(?:[.,]\d{1,2})?(?![\d.,]\d)/);
    if (!suffix && !prefix) return unclear;
    const raw = (suffix || prefix)[0];
    const start = suffix ? index - raw.length : index;
    const end = start + raw.length + unit.length;
    const value = raw.replace(/\s/g, "").replace(",", ".");
    if (!(Number(value) > 0) || Number(value) > 1e9 || start < lastEnd) return unclear;
    lastEnd = end;
    rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
    const code = /долар|USD|\$/iu.test(unit) ? "USD" : /€|EUR|євро/iu.test(unit) ? "EUR" : "UAH";
    values.push({ code, value, start });
  }
  const foreign = values.filter(item => item.code !== "UAH");
  const local = values.filter(item => item.code === "UAH");
  if (foreign.length > 1 || local.length > 1 || (foreign.length && rest.match(number))) return unclear;
  if (local.length && foreign.length) {
    const lead = text.slice(0, local[0].start);
    const debit = /(?:списали|списано|зняли|знято|фактично|з картки)(?:\s+з картки)?[\s:—-]*$/iu;
    if (!debit.test(lead) || /курс|не\s+(?:списали|зняли)/iu.test(text)) return unclear;
  }
  return { foreign: foreign[0] && { code: foreign[0].code, value: foreign[0].value }, local: local[0]?.value.replace(".", ",") };
}

export async function getRate(code, date, signal) {
  const response = await fetch("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=" +
    code + "&date=" + date.replace(/-/g, "") + "&json", { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw Error("NBU");
  const [row] = await response.json();
  if (row?.cc !== code || row.exchangedate !== date.split("-").reverse().join(".") ||
      !Number.isFinite(row.rate) || row.rate <= 0) throw Error("NBU");
  return row.rate;
}

export function convert(value, rate) {
  // Округлюємо до копійки один раз, після множення цілих чисел.
  const scale = 10 ** (String(rate).split(".")[1]?.length || 0);
  const cents = Math.round(Number(value) * 100);
  const product = BigInt(cents) * BigInt(Math.round(rate * scale));
  return (Number((2n * product + BigInt(scale)) / (2n * BigInt(scale))) / 100).toFixed(2).replace(".", ",");
}

export function useMoneyFx(text, date, manual) {
  const { foreign, local, hint } = parseMoney(text);
  const code = foreign?.code;
  const [quote, setQuote] = useState(null);
  useEffect(() => {
    if (!code || !date || manual != null || local) return;
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => controller.abort(), 7000);
    setQuote(null);
    getRate(code, date, controller.signal)
      .then(rate => { if (active) setQuote({ code, date, rate }); })
      .catch(() => { if (active) setQuote({ code, date, failed: true }); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [code, date, manual, local]);
  const amount = manual ?? local ?? "";
  if (!foreign) return { amount, hint: manual == null ? hint : "" };
  const original = foreign.value.replace(".", ",") + " " + code;
  if (manual != null || local) {
    const detail = amount && original + (manual != null ? " · суму в гривнях введено вручну" : " · фактичне списання");
    return { amount, hint: detail, detail };
  }
  if (quote?.date !== date || quote?.code !== code) return { amount, hint: "отримую курс НБУ…" };
  if (quote.failed) return { amount, hint: "курс НБУ недоступний. введи суму в гривнях" };
  const detail = original + " × " + String(quote.rate).replace(".", ",") + " ₴ · НБУ " + date.split("-").reverse().join(".");
  return { amount: convert(foreign.value, quote.rate), hint: detail, detail };
}
