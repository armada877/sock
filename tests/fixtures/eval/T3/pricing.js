export function computeTotal(prices) {
  return prices.reduce((sum, price) => sum + price, 0);
}
