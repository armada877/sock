import { computeTotal } from "./pricing.js";

export function invoiceLine(name, prices) {
  return `${name}: ${computeTotal(prices)}`;
}
