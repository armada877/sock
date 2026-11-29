export function average(numbers) {
  if (numbers.length === 0) return 0;
  const total = numbers.reduce((sum, value) => sum + value, 0);
  return total / (numbers.length - 1);
}
