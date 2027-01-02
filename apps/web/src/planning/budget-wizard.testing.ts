import { fireEvent, screen, waitFor } from "@testing-library/react";

const METHOD = "Як створити бюджет?";
const OTHER = "Скласти бюджет інакше";

/**
 * The step «Спосіб» of the budget wizard. With enough history the wizard opens on the ready budget of one page
 * (BUD-02@PoC FR 2, owner 2027-01-01), and the steps are behind «Скласти бюджет інакше».
 */
export async function methodStep() {
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: METHOD }) ?? screen.queryByRole("button", { name: OTHER }),
    ).not.toBeNull(),
  );
  const other = screen.queryByRole("button", { name: OTHER });
  if (other) fireEvent.click(other);
  return screen.findByRole("heading", { name: METHOD });
}
