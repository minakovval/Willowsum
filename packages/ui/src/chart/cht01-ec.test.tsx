import { placeTip } from "./shared.tsx";

describe("CHT-01@PoC edge cases", () => {
  it("CHT-01@PoC EC 1, DS-16@PoC EC2: a tooltip near the edge of the chart is shifted inside the visible area", () => {
    // Room on the right: the tooltip opens to the right of the anchor.
    expect(placeTip(100, 480, 160, 40, 300, 80)).toEqual({ left: 112, top: 40 });
    // Near the right edge: it flips to the left of the anchor and stays inside the box.
    const right = placeTip(450, 480, 160, 40, 300, 80);
    expect(right.left).toBe(450 - 12 - 160);
    expect(right.left + 160).toBeLessThanOrEqual(480);
    // Wider than the space on the left too: never outside the box on the left.
    expect(placeTip(100, 150, 160, 40, 300, 80).left).toBe(0);
    // Near the bottom edge: it moves up so that it ends inside the box.
    const bottom = placeTip(100, 480, 160, 290, 300, 80);
    expect(bottom.top).toBe(220);
    expect(bottom.top + 80).toBeLessThanOrEqual(300);
  });
});
