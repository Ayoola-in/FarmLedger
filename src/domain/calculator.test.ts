import { describe, expect, it } from 'vitest';
import { evaluate, press } from './calculator';

const type = (keys: string, from = '') => keys.split(' ').reduce(press, from);

describe('evaluate', () => {
  it.each([
    ['2+3×4', 14], ['10−4−3', 3], ['0.1+0.2', 0.3], ['200+10%', 220], ['200−10%', 180], ['50×10%', 5], ['10%', 0.1],
    ['12÷5', 2.4], ['5×−3', -15], ['−5+2', -3], ['1500×30', 45000], ['7+', 7], ['100+50+10%', 165],
  ])('%s = %s', (expression, answer) => expect(evaluate(expression)).toBe(answer));
  it.each(['5÷0', '0÷0', '', '−', '%'])('has no answer for "%s"', (expression) => expect(evaluate(expression)).toBeNull());
});

describe('press', () => {
  it('builds a sum and clears it', () => {
    expect(type('1 2 + 3')).toBe('12+3');
    expect(type('back', '12+3')).toBe('12+');
    expect(type('C', '12+3')).toBe('');
  });
  it('replaces an operator instead of stacking them', () => {
    expect(type('5 + ×')).toBe('5×');
    expect(type('5 × −')).toBe('5×−');
    expect(type('5 × − +')).toBe('5+');
  });
  it('refuses what cannot be part of a sum', () => {
    expect(type('× 5')).toBe('5');
    expect(type('1 . 5 . 2')).toBe('1.52');
    expect(type('0 0 7')).toBe('7');
    expect(type('. 5')).toBe('0.5');
    expect(type('5 % %')).toBe('5%');
    expect(type('5 % 3')).toBe('5%×3');
    expect(type('+ %')).toBe('');
  });
});
