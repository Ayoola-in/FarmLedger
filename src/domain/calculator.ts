// A small calculator. The sum is kept as the text on screen, such as "12+3×4",
// and worked out here with the usual order: × and ÷ before + and −.

const TRAILING_OPERATORS = /[+−×÷]+$/;
const NUMBER = /^−?(\d+\.?\d*|\.\d+)(%?)/;
/** Beyond this a number can't be shown exactly. */
const LIMIT = 1e15;

/** The answer, or null when there isn't one. An unfinished operator at the end is ignored. */
export function evaluate(expression: string): number | null {
  let rest = expression.replace(TRAILING_OPERATORS, '');
  const next = (): { value: number; percent: boolean } | null => {
    const match = NUMBER.exec(rest);
    if (!match) return null;
    rest = rest.slice(match[0].length);
    const percent = match[2] === '%';
    const value = Number(match[1]) * (match[0].startsWith('−') ? -1 : 1);
    return { value: percent ? value / 100 : value, percent };
  };

  let total = 0;
  let sign = 1;
  for (let first = true; ; first = false) {
    const start = next();
    if (!start) return null;
    let term = start.value;
    let alone = true;
    while (rest[0] === '×' || rest[0] === '÷') {
      const divide = rest[0] === '÷';
      rest = rest.slice(1);
      const factor = next();
      if (!factor) return null;
      term = divide ? term / factor.value : term * factor.value;
      alone = false;
    }
    // "200+10%" adds 10% of the 200, as people expect from a calculator.
    if (!first && alone && start.percent) term *= total;
    total += sign * term;
    if (rest === '') break;
    if (rest[0] !== '+' && rest[0] !== '−') return null;
    sign = rest[0] === '+' ? 1 : -1;
    rest = rest.slice(1);
  }
  if (!Number.isFinite(total) || Math.abs(total) >= LIMIT) return null;
  // Drops floating point noise, so 0.1+0.2 is 0.3. Adding 0 turns −0 into 0.
  return Number(total.toPrecision(12)) + 0;
}

/** The sum after a key: a digit, ".", "%", an operator, "back" or "C". */
export function press(expression: string, key: string): string {
  if (key === 'C') return '';
  if (key === 'back') return expression.slice(0, -1);
  if ('+−×÷'.includes(key)) {
    if (key === '−' && (expression === '' || /[×÷]$/.test(expression))) return expression + key;
    const sum = expression.replace(TRAILING_OPERATORS, '');
    return sum === '' ? '' : sum + key;
  }
  if (key === '%') return /[\d.]$/.test(expression) ? `${expression}%` : expression;
  const joined = expression.endsWith('%') ? `${expression}×` : expression;
  const number = /[\d.]*$/.exec(joined)![0];
  if (key === '.') return number.includes('.') ? expression : joined + (number === '' ? '0.' : '.');
  return (number === '0' ? joined.slice(0, -1) : joined) + key;
}

/** A number as it would be typed, so an answer can be carried into the next sum. */
export function toKeys(value: number): string {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(10).replace(/\.?0+$/, '');
  return text.replace('-', '−');
}

/** The sum with thousands separated, for reading. */
export function display(expression: string): string {
  return expression.replace(/\d+(\.\d*)?/g, (n) => {
    const [whole = '', ...fraction] = n.split('.');
    return [whole.replace(/\B(?=(\d{3})+$)/g, ','), ...fraction].join('.');
  });
}
