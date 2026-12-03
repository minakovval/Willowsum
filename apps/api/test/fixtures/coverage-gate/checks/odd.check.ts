import { expect, it } from "vitest";
import { isOdd } from "../src/modules/demo/domain/parity.ts";

it("covers isOdd", () => expect(isOdd(3n)).toBe(true));
