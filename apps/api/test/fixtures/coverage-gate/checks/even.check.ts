import { expect, it } from "vitest";
import { isEven } from "../src/modules/demo/domain/parity.ts";

it("covers isEven", () => expect(isEven(4n)).toBe(true));
