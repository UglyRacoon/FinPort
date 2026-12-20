/** Нормализованный журнал операций, импорт, FIFO-налог и ребалансировка. */

export const IMPORT_TYPES = {
  CASH_IN: "Пополнение",
  CASH_OUT: "Вывод",
  BUY: "Покупка",
  SELL: "Продажа",
  DIVIDEND: "Дивиденды",
  AMORTISATION: "Амортизация",
  SPLIT: "Дробление",
  FEE: "Комиссия",
  TAX: "Налог",
  REPAYMENT_FULL: "Погашение",
};

export const isBondTicker = (t) => /^RU000|^SU/.test(String(t || ""));

export const canonicalType = (type) =>
  ({
    Пополнение: "CASH_IN",
    Вывод: "CASH_OUT",
    Покупка: "BUY",
    Продажа: "SELL",
    Дивиденд: "DIVIDEND",
    Дивиденды: "DIVIDEND",
    Купон: "DIVIDEND",
    Амортизация: "AMORTISATION",
    Дробление: "SPLIT",
    Сплит: "SPLIT",
    Комиссия: "FEE",
    Налог: "TAX",
    Погашение: "REPAYMENT_FULL",
  })[type] || type;

const round = (v, d = 2) => {
  const k = 10 ** d;
  return Math.round((Number(v) || 0) * k) / k;
};
const round2 = (v) => round(v, 2);
const D = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Идентичность операции. ID брокера/счёта/валюты обязательны: иначе две
 * одинаковые сделки одного дня склеиваются. Для строк без ID используется
 * кратность (см. dedupeIncoming), а не «первая встретилась — дубль».
 */
export const importKey = (o) => {
  const type = canonicalType(o.type);
  const cash = type === "CASH_IN" || type === "CASH_OUT";
  const trade = type === "BUY" || type === "SELL";
  const id = String(o.externalId ?? o.opId ?? o.executionId ?? "").trim();
  const byNote = cash && o.external === false;
  return [
    String(o.date || o.tradeAt || "").slice(0, 10),
    type,
    String(o.accountId || ""),
    String(o.currency || "RUB").toUpperCase(),
    cash ? "" : String(o.ticker || "").toUpperCase(),
    cash ? "" : D(o.quantity).toFixed(4),
    cash ? "" : D(o.price).toFixed(4),
    trade ? "" : D(o.amount).toFixed(2),
    byNote ? String(o.note || "").slice(0, 40) : "",
    id ? "id:" + id : "",
  ].join("|");
};

/**
 * Учитывает кратность строк без ID: два одинаковых пополнения/сделки в одном
 * файле не должны терять вторую строку, а повторный импорт того же файла —
 * добавлять её снова.
 */
export function dedupeIncoming(existingOps = [], incoming = []) {
  const counts = new Map();
  for (const o of existingOps) {
    const k = importKey(o);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const fresh = [];
  for (const o of incoming) {
    const k = importKey(o);
    const have = counts.get(k) || 0;
    if (have > 0) {
      counts.set(k, have - 1);
      continue;
    }
    fresh.push(o);
  }
  return { fresh, duplicates: incoming.length - fresh.length };
}

function eventFromIncome(income, holdings = []) {
  const names = new Map((holdings || []).map((h) => [h.ticker, h.name]));
  return (income || [])
    .filter((i) => ["Дивиденды", "Купон"].includes(i.type))
    .map((i, idx) => ({
      id: i.id || "inc-ev-" + idx,
      ticker: i.ticker,
      title: names.get(i.ticker) || i.ticker || "Выплата",
      type: i.type,
      date: i.date,
      amount: round((i.amountRub ?? i.amount) - (i.taxRub ?? i.tax ?? 0)),
      note: i.note || "Выплата по отчёту",
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/** Детерминированный пересчёт позиций и себестоимости по журналу. */
export function replayHoldings(ops = [], baseHoldings = []) {
  const baseBy = new Map(
    (baseHoldings || []).filter((h) => h.kind !== "Кэш" && h.ticker).map((h) => [h.ticker, h]),
  );
  const state = new Map();
  const get = (ticker) => {
    if (!state.has(ticker)) state.set(ticker, { qty: 0, cost: 0, lastPrice: 0 });
    return state.get(ticker);
  };
  const ordered = (ops || [])
    .map((o, i) => ({ o, i }))
    .sort((a, b) =>
      String(a.o.date || "").localeCompare(String(b.o.date || "")) ||
      String(a.o.time || "").localeCompare(String(b.o.time || "")) ||
      a.i - b.i,
    );
  for (const { o } of ordered) {
    const t = canonicalType(o.type);
    const ticker = String(o.ticker || "");
    if (!ticker) continue;
    if (t === "BUY" || t === "SELL" || t === "SPLIT" || t === "REPAYMENT_FULL") {
      const st = get(ticker);
      const q = Math.abs(D(o.quantity));
      if (t === "BUY") {
        const gross = Math.abs(D(o.gross)) || q * D(o.price);
        const nkd = Math.abs(D(o.accruedInterest ?? o.nkd));
        st.cost += Math.abs(D(o.amount)) || gross + nkd + D(o.fee);
        st.qty += q;
        if (D(o.price) > 0) st.lastPrice = D(o.price);
      } else if (t === "SELL") {
        const take = Math.min(st.qty, q);
        const avg = st.qty > 0 ? st.cost / st.qty : 0;
        st.cost = Math.max(0, st.cost - avg * take);
        st.qty = Math.max(0, st.qty - take);
        if (D(o.price) > 0) st.lastPrice = D(o.price);
      } else if (t === "SPLIT") {
        const ratio = D(o.quantity) || 1;
        if (ratio > 0) st.qty *= ratio;
      } else if (t === "REPAYMENT_FULL") {
        st.qty = 0;
        st.cost = 0;
      }
    }
  }
  const out = [];
  for (const [ticker, st] of state) {
    if (Math.abs(st.qty) <= 1e-6) continue;
    const base = baseBy.get(ticker);
    const unit = base && base.quantity > 0 ? base.value / base.quantity : st.lastPrice;
    const bond = isBondTicker(ticker);
    out.push({
      ...(base || {}),
      ticker,
      name: base?.name || ticker,
      kind: base?.kind || (bond ? "Облигации" : "Акции"),
      sector: base?.sector || (bond ? "Облигации" : "Прочее"),
      quantity: Math.round(st.qty * 1e6) / 1e6,
      cost: round2(st.cost),
      value: round2(st.qty * (Number(unit) || 0)),
      trend: base?.trend || [],
    });
  }
  for (const [ticker, h] of baseBy) {
    if (state.has(ticker)) continue;
    if (Math.abs(Number(h.quantity) || 0) > 1e-6) out.push({ ...h });
  }
  return out;
}

/** Слияние новых операций: позиции, кэш, итоги, доходы. Возвращает новый портфель. */
export function mergeImport(personal = {}, fresh = [], meta = {}) {
  const holdings = (personal.holdings || []).map((h) => ({ ...h }));
  const byTicker = new Map(holdings.map((h) => [h.ticker, h]));
  const ops = [...(personal.ops || [])];
  const income = [...(personal.income || [])];
  const incomeKeys = new Set(
    income.map((i) => [i.date, i.type, i.ticker, round(i.amount)].join("|")),
  );
  let cashDelta = 0;
  const source = meta.broker || meta.source || "";
  const preamble = {
    source: meta.broker || meta.source || undefined,
    accountId: meta.accountId || undefined,
  };

  const pushIncome = (o, type, amount, tax, currency) => {
    const key = [o.date, type, o.ticker, round(Math.abs(amount))].join("|");
    if (incomeKeys.has(key)) return;
    incomeKeys.add(key);
    const cur = String(currency || "RUB").toUpperCase();
    income.push({
      id: "inc-" + (o.externalId || o.opId || o.date + "-" + income.length),
      date: String(o.date || "").slice(0, 10),
      ticker: o.ticker || "",
      type,
      amount: round(Math.abs(amount)),
      amountRub: o.amountRub !== undefined ? o.amountRub : cur === "RUB" ? round(Math.abs(amount)) : null,
      tax: round(Math.abs(tax || 0)),
      taxRub: o.taxRub !== undefined ? o.taxRub : cur === "RUB" ? round(Math.abs(tax || 0)) : null,
      currency: currency || "RUB",
      note: String(o.note || ""),
      source: o.source || source || undefined,
      externalId: o.externalId || o.opId || undefined,
      accountId: o.accountId || meta.accountId || undefined,
    });
  };

  for (const raw of fresh) {
    const o = { ...raw };
    const type = canonicalType(o.type);
    const quantity = Math.abs(D(o.quantity));
    const price = D(o.price);
    const fee = D(o.fee);
    const amount = D(o.amount);
    const ccy = String(o.currency || "RUB").toUpperCase();
    const common = {
      ...preamble,
      source: o.source || preamble.source,
      accountId: o.accountId || preamble.accountId,
      currency: ccy,
      externalId: o.externalId || o.opId || o.executionId || undefined,
      executionId: o.executionId || undefined,
      time: o.time || undefined,
      rawRef: o.rawRef || undefined,
    };

    if (type === "SPLIT") {
      const h = byTicker.get(o.ticker);
      const ratio = D(o.quantity) || 0;
      if (h && ratio > 0 && h.quantity) {
        h.quantity = Math.round(h.quantity * ratio * 1e6) / 1e6;
        h.cost = Number(h.cost) || 0; /* база не меняется */
      }
      ops.push({
        id: "imp-" + ops.length,
        ...common,
        date: String(o.date || "").slice(0, 10),
        type: "Дробление",
        ticker: o.ticker,
        quantity: ratio,
        price: 0,
        amount: 0,
        cashDelta: 0,
        externalFlow: 0,
        fee: 0,
        external: false,
        note: String(o.note || ""),
      });
      continue;
    }

    if (type === "REPAYMENT_FULL") {
      const h = byTicker.get(o.ticker);
      if (h) {
        h.quantity = 0;
        h.cost = 0;
        h.value = 0;
      }
      ops.push({
        id: "imp-" + ops.length,
        ...common,
        date: String(o.date || "").slice(0, 10),
        type: "Погашение",
        ticker: o.ticker,
        quantity: 0,
        price: 0,
        amount,
        cashDelta: amount,
        externalFlow: 0,
        fee: 0,
        external: false,
        note: String(o.note || ""),
      });
      cashDelta += amount;
      continue;
    }

    if (type === "BUY" || type === "SELL") {
      let h = byTicker.get(o.ticker);
      if (!h) {
        const bond = isBondTicker(o.ticker);
        h = {
          ticker: o.ticker,
          name: String(o.note || o.ticker).slice(0, 60),
          kind: bond ? "Облигации" : "Акции",
          sector: bond ? "Облигации" : "Прочее",
          quantity: 0,
          value: 0,
          cost: 0,
          trend: [],
          source: common.source || undefined,
          accountId: common.accountId || undefined,
        };
        holdings.push(h);
        byTicker.set(o.ticker, h);
      }
      const gross = Number.isFinite(Number(o.gross)) && Number(o.gross) !== 0
        ? Math.abs(Number(o.gross))
        : quantity * price;
      const nkd = Math.abs(D(o.accruedInterest ?? o.nkd));
      const tradeAmount = gross + nkd + (type === "BUY" ? fee : -fee);
      const unit = h.quantity ? h.value / h.quantity : price;
      /* Денежный эффект: если пришла отдельная строка расчёта, сделка его не двигает. */
      let delta;
      if (o.cashDelta !== undefined && o.cashDelta !== null) delta = D(o.cashDelta);
      else if (amount !== 0) delta = type === "BUY" ? -Math.abs(amount) : Math.abs(amount);
      else delta = 0;
      if (type === "BUY") {
        h.quantity += quantity;
        h.cost += gross + nkd + fee;
      } else {
        const share = h.quantity > 0 ? Math.min(1, quantity / h.quantity) : 0;
        h.cost -= h.cost * share;
        h.quantity -= quantity;
      }
      h.value = h.quantity * unit;
      if (!h.source && common.source) h.source = common.source;
      ops.push({
        id: "imp-" + ops.length,
        ...common,
        date: String(o.date || "").slice(0, 10),
        type: IMPORT_TYPES[type],
        ticker: o.ticker,
        quantity,
        price,
        amount: type === "BUY" ? -round2(tradeAmount) : round2(tradeAmount),
        cashDelta: delta,
        externalFlow: 0,
        gross: round2(gross),
        accruedInterest: round2(nkd),
        fee,
        external: false,
        note: String(o.note || ""),
      });
      cashDelta += delta;
      continue;
    }

    let opType = IMPORT_TYPES[type] || type;
    if (type === "DIVIDEND") {
      const coupon = o.incomeType === "COUPON" || /купон/i.test(String(o.note || ""));
      opType = coupon ? "Купон" : "Дивиденды";
      pushIncome(o, opType, Math.abs(amount), o.tax ?? fee, ccy);
    } else if (type === "AMORTISATION") {
      opType = "Амортизация";
    }
    const flow =
      type === "CASH_IN" && o.external !== false
        ? Math.abs(amount)
        : type === "CASH_OUT" && o.external !== false
          ? -Math.abs(amount)
          : 0;
    const delta = o.cashDelta !== undefined && o.cashDelta !== null ? D(o.cashDelta) : amount;
    ops.push({
      id: "imp-" + ops.length,
      ...common,
      date: String(o.date || "").slice(0, 10),
      type: opType,
      ticker: o.ticker || "",
      quantity: 0,
      price: 0,
      amount: round2(amount),
      cashDelta: round2(delta),
      externalFlow: round2(flow),
      external: o.external !== false,
      fee: type === "DIVIDEND" ? 0 : fee,
      tax: type === "DIVIDEND" ? Math.abs(D(o.tax ?? fee)) : undefined,
      note: String(o.note || ""),
    });
    cashDelta += delta;
  }

  if (cashDelta) {
    let cash = byTicker.get("CASH");
    if (!cash) {
      cash = {
        ticker: "CASH",
        name: "Денежные средства",
        kind: "Кэш",
        sector: "Кэш",
        quantity: 1,
        value: 0,
        cost: 0,
        trend: [],
      };
      holdings.push(cash);
      byTicker.set("CASH", cash);
    }
    cash.value = round2(cash.value + cashDelta);
    cash.cost = cash.value;
  }

  /* Позиции и FIFO-себестоимость пересобираем из всего журнала: порядок
     загрузки файлов больше не влияет на остатки и сплиты. */
  const cashHolding = holdings.find((h) => h.kind === "Кэш" && h.ticker === "CASH");
  const replayed = replayHoldings(ops, holdings);
  holdings.length = 0;
  holdings.push(...replayed);
  if (cashHolding) holdings.push(cashHolding);
  for (const h of holdings) {
    if (h.kind !== "Кэш" && h.quantity > 0 && Number(h.cost) < 0) h.cost = 0;
  }

  const externalIn = ops
    .filter((o) => canonicalType(o.type) === "CASH_IN" && o.external !== false)
    .reduce((s, o) => s + Math.abs(D(o.amount)), 0);
  const externalOut = ops
    .filter((o) => canonicalType(o.type) === "CASH_OUT" && o.external !== false)
    .reduce((s, o) => s + Math.abs(D(o.amount)), 0);
  const value = round2(holdings.reduce((s, h) => s + (Number(h.value) || 0), 0));
  const totals = {
    ...(personal.totals || {}),
    value,
    invested: round2(externalIn),
    withdrawn: round2(externalOut),
    netInvested: round2(externalIn - externalOut),
  };
  const reports = [
    {
      id: "rep-" + Date.now(),
      name: meta.name || "Отчёт брокера",
      broker: meta.broker || "",
      date: new Date().toISOString(),
      count: fresh.length,
      added: fresh.length,
    },
    ...(personal.reports || []),
  ].slice(0, 40);
  const derivedEvents = income.length
    ? [
        ...eventFromIncome(income, holdings),
        ...(personal.events || []).filter((e) => !String(e.id || "").startsWith("inc-")),
      ]
    : personal.events;
  return {
    ...personal,
    holdings,
    ops,
    income,
    events: derivedEvents,
    totals,
    reports,
    mode: personal.mode || "imported",
    broker: personal.broker || meta.broker || meta.source || undefined,
    source: personal.source || meta.broker || meta.source || personal.source,
    priceSource: meta.broker || personal.priceSource,
  };
}

export const TAX_BRACKETS = [
  { upTo: 2_400_000, rate: 0.13 },
  { upTo: Infinity, rate: 0.15 },
];
export const TAX_THRESHOLD = 2_400_000;

/** Маржинальная оценка НДФЛ по упрощённой модели 13/15% (не декларация). */
export function taxForBase(base) {
  let left = Math.max(Number(base) || 0, 0);
  let prev = 0;
  let tax = 0;
  for (const b of TAX_BRACKETS) {
    if (left <= 0) break;
    const width = b.upTo === Infinity ? left : Math.max(0, b.upTo - prev);
    const part = Math.min(left, width);
    tax += part * b.rate;
    left -= part;
    prev = b.upTo;
  }
  return round2(tax);
}

export function taxReport(personal = {}, year = new Date().getFullYear()) {
  const ops = [...(personal.ops || [])].sort((a, b) =>
    String(a.date).localeCompare(String(b.date)),
  );
  const lots = new Map();
  const realized = new Map();
  let missingCost = 0;
  const warnings = [];
  for (const o of ops) {
    const t = canonicalType(o.type);
    const q = Math.abs(D(o.quantity));
    if (!o.ticker || !q) continue;
    if (t === "SPLIT") {
      const arr = lots.get(o.ticker) || [];
      const ratio = Number(o.quantity) || Number(o.ratio) || 0;
      if (ratio > 0) {
        for (const lot of arr) {
          lot[0] *= ratio;
          lot[1] /= ratio;
        }
      }
      continue;
    }
    if (t === "BUY") {
      const arr = lots.get(o.ticker) || [];
      const gross = Math.abs(D(o.gross)) || q * D(o.price);
      const nkd = Math.abs(D(o.accruedInterest ?? o.nkd));
      const costTotal = Math.abs(D(o.amount)) || gross + nkd + D(o.fee) || gross;
      arr.push([q, costTotal / q]);
      lots.set(o.ticker, arr);
      continue;
    }
    if (t === "SELL") {
      const arr = lots.get(o.ticker) || [];
      let left = q;
      let cost = 0;
      let covered = 0;
      while (left > 1e-9 && arr.length) {
        const [lq, lu] = arr[0];
        const take = Math.min(lq, left);
        cost += take * lu;
        covered += take;
        left -= take;
        if (lq - take <= 1e-9) arr.shift();
        else arr[0] = [lq - take, lu];
      }
      if (left > 1e-9) {
        missingCost += left;
        warnings.push("Продажа " + o.ticker + " " + o.date + ": нет себестоимости для " + round(left, 4) + " шт.");
      }
      const proceeds = Math.abs(D(o.gross)) || (D(o.amount) ? Math.abs(D(o.amount)) : q * D(o.price));
      /* в прибыль попадает только покрытая известной себестоимостью часть */
      const proceedsCovered = q > 0 ? proceeds * (covered / q) : 0;
      if (String(o.date).slice(0, 4) === String(year) && covered > 0) {
        realized.set(o.ticker, (realized.get(o.ticker) || 0) + (proceedsCovered - cost));
      }
    }
  }
  const income = (personal.income || []).filter((i) => String(i.date).slice(0, 4) === String(year));
  const rubValue = (i) => {
    const cur = String(i.currency || "RUB").toUpperCase();
    if (cur === "RUB" || cur === "SUR") return D(i.amountRub ?? i.amount);
    if (i.amountRub !== undefined && i.amountRub !== null) return D(i.amountRub);
    return null; /* валютная выплата без курса — не считаем её рублём 1:1 */
  };
  const rubTax = (i) => {
    const cur = String(i.currency || "RUB").toUpperCase();
    if (cur === "RUB" || cur === "SUR") return D(i.taxRub ?? i.tax ?? 0);
    if (i.taxRub !== undefined && i.taxRub !== null) return D(i.taxRub);
    return null;
  };
  let fxIncomplete = false;
  const dividends = income
    .filter((i) => i.type === "Дивиденды")
    .reduce((s, i) => { const v = rubValue(i); if (v === null) { fxIncomplete = true; return s; } return s + v; }, 0);
  const coupons = income
    .filter((i) => i.type === "Купон")
    .reduce((s, i) => { const v = rubValue(i); if (v === null) { fxIncomplete = true; return s; } return s + v; }, 0);
  const withheld = income.reduce((s, i) => { const v = rubTax(i); return v === null ? s : s + v; }, 0);
  const gain = [...realized.values()].filter((v) => v > 0).reduce((s, v) => s + v, 0);
  const loss = -[...realized.values()].filter((v) => v < 0).reduce((s, v) => s + v, 0);
  const base = Math.max(gain - loss, 0);
  const tax = taxForBase(base);
  const topRate = base + dividends + coupons > TAX_THRESHOLD ? 15 : 13;
  const positions = (personal.holdings || [])
    .filter((h) => h.kind !== "Кэш" && h.quantity > 0)
    .map((h) => {
      const gainPos = Math.max(0, h.value - h.cost);
      return {
        ticker: h.ticker,
        name: h.name,
        quantity: h.quantity,
        value: round2(h.value),
        cost: round2(h.cost),
        gain: round2(h.value - h.cost),
        tax: round2(gainPos * (topRate / 100)),
      };
    });
  return {
    year,
    dividends: round2(dividends),
    coupons: round2(coupons),
    withheld: round2(withheld),
    gain: round2(gain),
    loss: round2(loss),
    base: round2(base),
    tax,
    rate: topRate,
    effectiveRate: base > 0 ? round((tax / base) * 100, 4) : topRate,
    estimate: true,
    complete: missingCost <= 1e-9 && !fxIncomplete,
    missingCost: round(missingCost, 6),
    fxIncomplete,
    warnings,
    realized: [...realized.entries()].map(([ticker, v]) => ({ ticker, pnl: round2(v) })),
    positions,
  };
}

/** Ребалансировка: целые лоты, комиссия, общий бюджет, без перерасхода. */
export function rebalanceOf(personal = {}, deposit = 0, options = {}) {
  const holdings = personal.holdings || [];
  const total = holdings.reduce((s, h) => s + (Number(h.value) || 0), 0) + Number(deposit || 0);
  const targets = Array.isArray(personal.targets) ? personal.targets : [];
  const byTicker = new Map(holdings.map((h) => [h.ticker, h]));
  const allowSells = options.allowSells !== false;
  const feeRate = Math.max(0, Number(options.feeRate ?? personal.feeRate ?? 0)) / 100;
  const warnings = [];
  const seen = new Set();
  const validTargets = [];
  for (const t of targets) {
    const ticker = String(t?.ticker || "").toUpperCase();
    if (!ticker || seen.has(ticker)) {
      warnings.push("Пропущен пустой или повторяющийся тикер в целях");
      continue;
    }
    seen.add(ticker);
    const weight = Number(t.weight);
    if (!Number.isFinite(weight) || weight < 0) {
      warnings.push("Некорректный вес цели " + ticker);
      continue;
    }
    validTargets.push({ ticker, weight });
  }
  const weightSum = validTargets.reduce((s, t) => s + t.weight, 0);
  if (weightSum > 100.5) warnings.push("Сумма целевых долей больше 100%");
  const rows = validTargets.map((t) => {
    const h = byTicker.get(t.ticker);
    const now = h ? Number(h.value) || 0 : 0;
    const price = h && h.quantity ? now / h.quantity : 0;
    const lot = Math.max(1, Number(h?.lot) || 1);
    const targetValue = (total * Number(t.weight || 0)) / 100;
    const delta = targetValue - now;
    const lotPrice = price * lot;
    const unitCost = lotPrice * (1 + feeRate);
    let lots = 0;
    if (unitCost > 0) {
      if (delta > 0) lots = Math.floor((delta + 1e-9) / unitCost);
      else if (allowSells) lots = -Math.min(Math.floor((Math.abs(delta) + 1e-9) / lotPrice), Math.floor((Number(h?.quantity) || 0) / lot));
    }
    if (!allowSells && lots < 0) lots = 0;
    return {
      ticker: t.ticker,
      name: h?.name || t.ticker,
      weight: total ? round((now / total) * 100, 2) : 0,
      target: Number(t.weight || 0),
      value: round2(now),
      targetValue: round2(targetValue),
      delta: round2(delta),
      lots,
      lotPrice: round2(lotPrice),
      feeRate: round(feeRate * 100, 4),
      action: price <= 0 ? "нужна цена" : lots > 0 ? "купить" : lots < 0 ? "сократить" : "держать",
    };
  });
  const sells = rows.filter((r) => r.lots < 0);
  const saleProceeds = sells.reduce((s, r) => s + Math.abs(r.lots) * r.lotPrice * (1 - feeRate), 0);
  let cash = Math.max(0, Number(deposit) || 0) + saleProceeds;
  const buys = rows
    .filter((r) => r.lots > 0)
    .sort((a, b) => b.target - a.target);
  for (const r of buys) {
    const unitCost = r.lotPrice * (1 + feeRate);
    const affordable = unitCost > 0 ? Math.floor((cash + 1e-9) / unitCost) : 0;
    if (r.lots > affordable) r.lots = affordable;
    if (r.lots === 0) r.action = "держать";
    cash -= r.lots * unitCost;
  }
  rows.sort((a, b) => b.target - a.target || b.value - a.value);
  for (const r of rows) {
    if (r.action === "купить" && r.lots <= 0) r.action = "держать";
    if (r.action === "сократить" && r.lots >= 0) r.action = "держать";
  }
  const plan = rows
    .filter((r) => r.lots)
    .map((r) => ({
      ticker: r.ticker,
      action: r.action,
      lots: Math.abs(r.lots),
      sum: round2(Math.abs(r.lots) * r.lotPrice),
      fee: round2(Math.abs(r.lots) * r.lotPrice * feeRate),
    }));
  return {
    total: round2(total),
    deposit: Number(deposit || 0),
    allowSells,
    feeRate: round(feeRate * 100, 4),
    cashLeft: round2(Math.max(0, cash)),
    rows,
    plan,
    warnings,
  };
}
