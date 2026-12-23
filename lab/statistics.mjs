// Smaller differences come and go between runs of the same build, even if six pairs agree on them.
export const noticeable = 0.02

const sorted = (list) => [...list].sort((a, b) => a - b)

export function median(list) {
  const s = sorted(list)
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2
}

// The interval that holds the true median with at least 95% confidence whatever the distribution: drop as
// many values at each end as the binomial distribution allows. Needs six values.
export function interval(list) {
  const s = sorted(list)
  let tail = 0.5 ** s.length
  let term = tail
  let drop = 0
  while (true) {
    term *= (s.length - drop) / (drop + 1)
    if ((tail += term) > 0.025) break
    drop++
  }
  return [s[drop], s[s.length - 1 - drop]]
}

// Two lists of times, measured in pairs.
export function compare(a, b) {
  const ratios = a.map((time, i) => b[i] / time)
  const [low, high] = interval(ratios)
  const ratio = median(ratios)
  return {
    medianA: median(a), medianB: median(b), ratio, low, high,
    verdict: low > 1 && ratio >= 1 + noticeable ? 'slower' : high < 1 && ratio <= 1 - noticeable ? 'faster' : 'no clear difference',
  }
}
