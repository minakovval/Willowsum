import { attachmentRoutes } from "./attachments.ts";
import { attributesRoutes } from "./attributes.ts";
import { historyRoutes } from "./history.ts";
import { reviewRoutes } from "./review.ts";
import { transactionsRoutes as recordRoutes } from "./routes.ts";
import { similarRoutes } from "./similar.ts";

export const transactionsRoutes = [
  ...recordRoutes,
  ...attributesRoutes,
  ...attachmentRoutes,
  ...reviewRoutes,
  ...historyRoutes,
  ...similarRoutes,
];
export {
  createTransactionsServices,
  transactionAudit,
  type CategoryTransactions,
  type TransactionsServices,
} from "./services.ts";
