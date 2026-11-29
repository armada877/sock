import { computeTotal } from "./pricing.js";

export function summary(orders) {
  return computeTotal(orders.map((prices) => computeTotal(prices)));
}
