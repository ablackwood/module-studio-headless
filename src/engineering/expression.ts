import type { EngineeringDimension, EngineeringExpression } from './types';

type Quantity = { value: number; length: number; angle: number };
type ParameterValue = { id: string; value: number; dimension: EngineeringDimension };
const powers: Record<EngineeringDimension, [number, number]> = {
  scalar: [0, 0], length: [1, 0], angle: [0, 1], area: [2, 0], volume: [3, 0],
};
const units: Record<string, Quantity> = {
  mm: { value: .001, length: 1, angle: 0 }, cm: { value: .01, length: 1, angle: 0 },
  m: { value: 1, length: 1, angle: 0 }, um: { value: .000001, length: 1, angle: 0 },
  in: { value: .0254, length: 1, angle: 0 }, ft: { value: .3048, length: 1, angle: 0 },
  rad: { value: 1, length: 0, angle: 1 }, deg: { value: Math.PI / 180, length: 0, angle: 1 },
};
const reserved = new Set([...Object.keys(units), 'pi', 'constructor', 'prototype', '__proto__']);
export const expressionLimits = { characters: 512, tokens: 256, depth: 32, parameters: 128, bindings: 512 };
export function validParameterName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name) && !reserved.has(name);
}
function tokens(text: string): string[] {
  if (typeof text !== 'string' || !text.trim() || text.length > expressionLimits.characters)
    throw new Error('Expression must contain 1-512 characters.');
  const result: string[] = [];
  let at = 0;
  while (at < text.length) {
    const remaining = text.slice(at), whitespace = /^\s+/.exec(remaining);
    if (whitespace) { at += whitespace[0].length; continue; }
    const token = /^(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[()+*/^+-])/.exec(remaining)?.[0];
    if (!token) throw new Error(`Unsupported expression character at ${at + 1}. Use numbers, units, parameter names and arithmetic only.`);
    result.push(token); at += token.length;
    if (result.length > expressionLimits.tokens) throw new Error('Expression exceeds 256 tokens.');
  }
  return result;
}
export function expressionNames(text: string): string[] {
  return [...new Set(tokens(text).filter(token => /^[A-Za-z_]/.test(token) && !Object.hasOwn(units, token) && token !== 'pi'))];
}
export function renameExpression(text: string, names: Map<string, string>): string {
  return tokens(text).map(token => names.get(token) ?? token).join(' ');
}
export function evaluateExpression(text: string, dimension: EngineeringDimension,
  parameter?: (name: string) => ParameterValue): EngineeringExpression {
  if (!Object.hasOwn(powers, dimension)) throw new Error('Unknown engineering dimension.');
  const input = tokens(text), references = new Map<string, string>();
  let at = 0, depth = 0, dimensionalInput = false;
  const check = (q: Quantity): Quantity => {
    if (!Number.isFinite(q.value) || Math.abs(q.value) > 1e12 || Math.abs(q.length) > 12 || Math.abs(q.angle) > 12)
      throw new Error('Expression exceeds finite numeric/dimensional limits.');
    return q;
  };
  const unitless = (value: number): Quantity => ({ value, length: 0, angle: 0 });
  const multiply = (a: Quantity, b: Quantity, divide = false): Quantity => {
    if (divide && b.value === 0) throw new Error('Expression divides by zero.');
    const sign = divide ? -1 : 1;
    return check({ value: divide ? a.value / b.value : a.value * b.value, length: a.length + sign * b.length, angle: a.angle + sign * b.angle });
  };
  const primary = (): Quantity => {
    if (++depth > expressionLimits.depth) throw new Error('Expression nesting exceeds 32 levels.');
    try {
      const token = input[at++];
      if (token === '(') {
        const q = addition();
        if (input[at++] !== ')') throw new Error('Expression has an unmatched parenthesis.');
        return q;
      }
      if (token === undefined) throw new Error('Complete the expression.');
      if (/^(?:\d|\.)/.test(token)) return check(unitless(Number(token)));
      if (token === 'pi') return unitless(Math.PI);
      if (Object.hasOwn(units, token)) { dimensionalInput = true; return { ...units[token] }; }
      if (!validParameterName(token)) throw new Error(`Invalid or unsupported parameter: ${token}.`);
      if (!parameter) throw new Error(`Undefined parameter: ${token}.`);
      const value = parameter(token), power = powers[value.dimension];
      if (!power) throw new Error(`Parameter ${token} has an invalid dimension.`);
      references.set(token, value.id);
      dimensionalInput ||= !!(power[0] || power[1]);
      return check({ value: value.value, length: power[0], angle: power[1] });
    } finally { depth--; }
  };
  const exponent = (): Quantity => {
    let q = primary();
    if (input[at] === '^') {
      if (++depth > expressionLimits.depth) throw new Error('Expression nesting exceeds 32 levels.');
      at++;
      let n: Quantity;
      try { n = unary(); } finally { depth--; }
      if (n.length || n.angle || !Number.isInteger(n.value) || Math.abs(n.value) > 4)
        throw new Error('Powers require a dimensionless integer from -4 to 4.');
      if (q.value === 0 && n.value < 0) throw new Error('Zero cannot have a negative power.');
      q = check({ value: q.value ** n.value, length: q.length * n.value, angle: q.angle * n.value });
    }
    return q;
  };
  const unary = (): Quantity => {
    if (input[at] === '+' || input[at] === '-') {
      if (++depth > expressionLimits.depth) throw new Error('Expression nesting exceeds 32 levels.');
      const sign = input[at++] === '-' ? -1 : 1;
      try { const q = unary(); return { ...q, value: q.value * sign }; } finally { depth--; }
    }
    return exponent();
  };
  const product = (): Quantity => {
    let q = unary();
    while (input[at] === '*' || input[at] === '/' || Object.hasOwn(units, input[at] ?? '')) {
      const op = input[at];
      if (op === '*' || op === '/') at++;
      q = multiply(q, unary(), op === '/');
    }
    return q;
  };
  const addition = (): Quantity => {
    let q = product();
    while (input[at] === '+' || input[at] === '-') {
      const subtract = input[at++] === '-', b = product();
      if (q.length !== b.length || q.angle !== b.angle) throw new Error('Addition/subtraction requires matching dimensions. Use explicit units, for example width + 2 mm.');
      q = check({ ...q, value: subtract ? q.value - b.value : q.value + b.value });
    }
    return q;
  };
  const q = addition();
  if (at !== input.length) throw new Error(`Unexpected expression token: ${input[at]}. Function calls and arbitrary code are unsupported.`);
  const expected = powers[dimension];
  if (!dimensionalInput && !q.length && !q.angle && dimension !== 'scalar') {
    q.length = expected[0]; q.angle = expected[1];
    q.value *= dimension === 'angle' ? Math.PI / 180 : .001 ** expected[0];
  }
  if (q.length !== expected[0] || q.angle !== expected[1]) throw new Error(`Expression dimension does not match ${dimension}.`);
  return { text: text.trim(), dimension, value: check(q).value, references: [...references].map(([name, id]) => ({ name, id })) };
}
