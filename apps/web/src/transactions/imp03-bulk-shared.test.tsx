import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider, type Translate } from "@willowsum/i18n";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain } from "../auth/testing.tsx";
import { BulkBanner } from "./BulkBanner.tsx";
import { BulkRunDialog, SummaryBox } from "./BulkDialog.tsx";
import { issueReasonsText, type BulkReport } from "./bulk.ts";

/** IMP-03@poc FR 33: the dialog and the report of a bulk action, shared with «Пари». Synthetic data only. */
const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

const report = (over: Partial<BulkReport> = {}): BulkReport => ({
  id: id(99),
  action: "transactions.mark-transfer",
  status: "completed",
  background: false,
  count: 3,
  processed: 3,
  changed: 2,
  skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 1 },
  skippedRecords: [{ id: id(3), reason: "invalid", issue: "transaction.pending" }],
  undo: { available: true, until: "2099-01-01T00:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-10-12T00:00:00Z",
  endedAt: "2026-10-12T00:00:01Z",
  ...over,
});

function banner(over: Partial<BulkReport> = {}) {
  render(
    <I18nProvider>
      <AuthApiProvider value={fakeApi({}).client}>
        <BulkBanner
          tracked={{ id: id(99), report: report(over) }}
          failed={null}
          reload={() => undefined}
          now={Date.now}
          onChanged={() => undefined}
        />
      </AuthApiProvider>
    </I18nProvider>,
  );
}

const shown = () => plain(document.body.textContent);

afterEach(cleanup);

describe("IMP-03@poc FR 33: the report of «Це переказ» and «Це не переказ»", () => {
  it("names the action and the reason the validation gave", () => {
    banner();
    expect(shown()).toContain("Позначено переказом 2 з 3");
    expect(shown()).toContain("Пропущено 1: транзакція ще не проведена.");
  });

  it("several reasons come with the count of each", () => {
    banner({
      action: "transactions.not-a-transfer",
      changed: 0,
      skipped: { unavailable: 0, unchanged: 1, conflict: 0, invalid: 2 },
      skippedRecords: [
        { id: id(1), reason: "unchanged", issue: null },
        { id: id(2), reason: "invalid", issue: "transaction.hidden" },
        { id: id(3), reason: "invalid", issue: "transaction.zero" },
      ],
    });
    expect(shown()).toContain("Знято позначку переказу: 0 з 3");
    expect(shown()).toContain("без змін — 1, прихована транзакція — 1, нульова сума — 1");
  });

  it("the progress of a background run has its own title", () => {
    banner({ status: "running", background: true, processed: 1 });
    expect(shown()).toContain("Позначаємо переказом");
  });
});

describe("IMP-03@poc FR 33: the shared dialog of a bulk action", () => {
  it("shows the caller's title, button and summary, and its own words for 422 LIMIT_REACHED", async () => {
    const api = fakeApi({
      "POST /v1/bulk-actions/preview": {
        status: 422,
        body: { code: "LIMIT_REACHED", limit: 500, status: 422, type: "about:blank", title: "" },
        headers: { "content-type": "application/problem+json" },
      },
    });
    render(
      <I18nProvider>
        <AuthApiProvider value={api.client}>
          <BulkRunDialog
            title="Це переказ: 501"
            confirmLabel="Це переказ"
            body={{
              action: "transactions.mark-transfer",
              selection: { kind: "ids", ids: [id(1)] },
              params: {},
            }}
            summary={(preview) => <SummaryBox preview={preview} names={new Map()} line="" />}
            limitText={(limit) => `Не більше ${limit} за раз.`}
            onClose={() => undefined}
            onStarted={() => undefined}
          />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByText("Не більше 500 за раз.")).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Це переказ" });
    fireEvent.click(confirm);
    expect(api.calls.filter((c) => c.path === "/v1/bulk-actions")).toEqual([]);
  });
});

describe("IMP-03@poc FR 33: the reasons of a summary, where only three examples are known", () => {
  it("ten skipped are not all given the reason of the three examples", () => {
    const t = ((key: string) => key) as unknown as Translate;
    const hidden = Array.from({ length: 3 }, () => "transaction.hidden");
    const skipped = (invalid: number) => ({ unavailable: 0, unchanged: 0, conflict: 0, invalid });
    expect(issueReasonsText(t, skipped(3), hidden)).toBe("bulk.issue.hidden");
    expect(issueReasonsText(t, skipped(10), hidden)).toBe("bulk.reason.invalid");
  });
});
