// Safety thresholds and analytics continue to use low and high. Keep the
// preview and tiles in sync and respect the server's hundredth precision.
export function neutralBand({ low, high, changeLowMargin = 1.5, changeHighMargin = 1 } = {}) {
  if (![low, high, changeLowMargin, changeHighMargin].every(Number.isFinite) ||
      changeLowMargin < 0 || changeHighMargin < 0) return null;
  const from = Math.round((low + changeLowMargin) * 100) / 100;
  const to = Math.round((high - changeHighMargin) * 100) / 100;
  return from < to ? { from, to } : null;
}

// Use measured endpoints in mmol/L. The arrow still represents speed over
// the actual elapsed time, even when every tile has the same background.
export function changeContext(value, { delta, trend }, settings) {
  const band = neutralBand(settings);
  if (!band || !Number.isFinite(value) || !Number.isFinite(delta) || !trend) return null;
  const { low, high } = settings;
  const start = Number((value - delta).toFixed(9));
  const fast = trend === "falling_fast" || trend === "rising_fast";
  const result = (tone, reason) => ({ tone, reason, start });

  // Keep a low reading conspicuous even on the way back. A falling high
  // reading can be moving towards the range while still being above it.
  if (value < low) return result("red", "below");
  if (value > high) {
    if (delta < 0) return result("teal", "toward");
    return result(fast ? "red" : "amber", "above");
  }

  const nearLow = value < band.from;
  const nearHigh = value > band.to;
  const back = start < low || start > high;
  if (!nearLow && !nearHigh) return result("neutral", back ? "back" : "inside");
  if (nearLow && delta <= 0) return result(fast ? "red" : "amber", "nearLow");
  if (nearHigh && delta >= 0) return result(fast ? "red" : "amber", "nearHigh");
  if (back) return result("teal", "back");
  return result(fast ? "amber" : "neutral", nearLow ? "nearLow" : "nearHigh");
}

/** Where the dashed lines in the glucose curves go. Display only: the green band and every figure keep low and high. */
export function guideLines({ low, high, lineLow = null, lineHigh = null }) {
  return { low: lineLow ?? low, high: lineHigh ?? high };
}
