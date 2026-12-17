import { exchangeRate, Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { listProposals, type ProposalDeps } from "./proposals.ts";

/**
 * FIN-03@accounts FR 5 б) (wave 5 row 17): in two currencies the pair is checked «до 3 % за курсом дати (ECB, для UAH —
 * НБУ)». Which source answers is module fx-rates' rule (its `rates`, wave 5 row 11); the search asks it for the
 * pair itself (never a cross rate it makes through the hryvnia), on the earlier side's date, and measures the 3 % at
 * the rate it gets back. No I/O: the ports are fakes.
 */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const HOUSEHOLD = "33333333-3333-4333-8333-333333333333";

const side = (id: string, accountId: string, amount: string, currency: string, date: string) => ({
  transactionId: id,
  accountId,
  amount: Money.of(amount, currency),
  date,
  importBatchId: null,
});

function deps(
  pairs: ReturnType<typeof pair>[],
  answer: (r: { from: string; to: string; date: string }) => ReturnType<typeof exchangeRate> | null,
) {
  const rates = vi.fn(async (requests: readonly { from: string; to: string; date: string }[]) =>
    requests.map(answer),
  );
  const d: ProposalDeps = { candidates: { candidatePairs: async () => pairs }, rates };
  return { d, rates };
}

const pair = (
  i: number,
  out: [string, string, string],
  into: [string, string, string],
): { outflow: ReturnType<typeof side>; inflow: ReturnType<typeof side> } => ({
  outflow: side(`out-${i}`, A, ...out),
  inflow: side(`in-${i}`, B, ...into),
});

/** ECB reference rate of the synthetic day: 1 EUR = 1,0800 USD. */
const ecbEurUsd = exchangeRate({
  base: "EUR",
  quote: "USD",
  rate: "1.08",
  date: "2026-11-02",
  source: "ECB",
});
/** NBU official rate of the same day: 1 EUR = 43,50 UAH. */
const nbuEurUah = exchangeRate({
  base: "EUR",
  quote: "UAH",
  rate: "43.5",
  date: "2026-11-02",
  source: "NBU",
});

describe("FIN-03@accounts FR 5: in two currencies — up to 3 % at the rate of the date (ECB, for UAH the NBU)", () => {
  it("FIN-03@accounts FR 5: the search asks fx-rates for the pair itself on the earlier side's date and keeps the source it answers with — ECB for EUR → USD, NBU for EUR → UAH", async () => {
    const { d, rates } = deps(
      [
        pair(1, ["-100.00", "EUR", "2026-11-02"], ["108.00", "USD", "2026-11-04"]),
        pair(2, ["-100.00", "EUR", "2026-11-03"], ["4350.00", "UAH", "2026-11-02"]),
      ],
      (r) => (r.to === "USD" ? ecbEurUsd : nbuEurUah),
    );
    const { candidates } = await listProposals(d, HOUSEHOLD);
    expect(rates).toHaveBeenCalledTimes(1);
    expect(rates.mock.calls[0]?.[0]).toEqual([
      { from: "EUR", to: "USD", date: "2026-11-02" },
      { from: "EUR", to: "UAH", date: "2026-11-02" },
    ]);
    const bySource = Object.fromEntries(
      candidates.map((p) => [p.outflow.transactionId, p.kind === "cross-currency" ? p.rate.source : null]),
    );
    expect(bySource).toEqual({ "out-1": "ECB", "out-2": "NBU" });
  });

  it("FIN-03@accounts FR 5: at the ECB's 1,08 the debit of 100,00 EUR is 108,00 USD — 104,76 and 111,24 USD (3 %) are pairs, 104,75 and 111,25 USD are not", async () => {
    const at = async (credit: string) => {
      const { d } = deps(
        [pair(1, ["-100.00", "EUR", "2026-11-02"], [credit, "USD", "2026-11-02"])],
        () => ecbEurUsd,
      );
      return (await listProposals(d, HOUSEHOLD)).candidates;
    };
    const low = await at("104.76");
    expect(low).toHaveLength(1);
    const [p] = low;
    expect(
      p?.kind === "cross-currency" && [p.converted.toDecimalString(), p.difference.toDecimalString()],
    ).toEqual(["108", "-3.24"]);
    expect(await at("111.24")).toHaveLength(1);
    expect(await at("104.75")).toEqual([]);
    expect(await at("111.25")).toEqual([]);
  });

  it("FIN-03@accounts FR 5: without a rate of the date (or an earlier one) a pair in two currencies is no proposal; a rate of another pair is never used", async () => {
    const candidate = pair(1, ["-100.00", "EUR", "2026-11-02"], ["108.00", "USD", "2026-11-02"]);
    expect((await listProposals(deps([candidate], () => null).d, HOUSEHOLD)).candidates).toEqual([]);
    const wrong = exchangeRate({
      base: "USD",
      quote: "EUR",
      rate: "0.925925925925925926",
      date: "2026-11-02",
      source: "ECB",
    });
    expect((await listProposals(deps([candidate], () => wrong).d, HOUSEHOLD)).candidates).toEqual([]);
  });

  it("FIN-03@accounts FR 5: pairs in one currency ask for no rate at all", async () => {
    const { d, rates } = deps(
      [pair(1, ["-100.00", "EUR", "2026-11-02"], ["98.00", "EUR", "2026-11-05"])],
      () => null,
    );
    expect((await listProposals(d, HOUSEHOLD)).candidates).toHaveLength(1);
    expect(rates).not.toHaveBeenCalled();
  });
});
